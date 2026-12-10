import { getMessageBytes, matchMaker } from '@colyseus/core';
import { Protocol } from '@colyseus/sdk';
import { WebSocketClient } from '@colyseus/ws-transport';
import { expect, it, vi } from 'vitest';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ACTION_GENERATION_MESSAGE, ACTION_MESSAGE, MULTIPLAYER_PROTOCOL_VERSION, REACTOR_RESCUE_ROOM,
  type ActionAcknowledgement, type ActionRequest,
} from '../../shared/src/multiplayer.ts';
import { ROOM_CODE_PATH } from '../../shared/src/room-code.ts';
import { sendGameplayAction, startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { DISCONNECTED_SEAT_GRACE_MS, LOBBY_EXPIRATION_MS, ReactorRescueRoom } from './reactor-rescue-room.ts';
import type { SynchronizedRoomState } from './room-state.ts';

const options = { protocolVersion: MULTIPLAYER_PROTOCOL_VERSION, crewSize: 2 };

it('returns active room and timer counts to baseline across play and lobby expiration cycles', async () => {
  let now = 0;
  const harness = await startMultiplayerHarness({}, () => now);
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  const rooms = () => matchMaker.query({ name: REACTOR_RESCUE_ROOM });
  try {
    const baseline = (await rooms()).length;
    for (let cycle = 0; cycle < 3; cycle++) {
      const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, options);
      const room = matchMaker.getLocalRoomById(host.roomId);
      if (!(room instanceof ReactorRescueRoom)) throw new Error('Expected the production room');
      vi.spyOn(room.clock, 'tick').mockImplementation(() => {});
      const schedule = vi.spyOn(room.clock, 'setInterval');
      const disposed = vi.spyOn(room, 'onDispose');
      const roomCode = room.state.roomCode;
      const send = async (action: ActionRequest) => {
        let acknowledgement: ActionAcknowledgement | undefined;
        const unsubscribe = host.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (ack) => {
          if (ack.requestId === action.requestId) acknowledgement = ack;
        });
        try {
          sendGameplayAction(host, action);
          await vi.waitFor(() => expect(acknowledgement).toMatchObject({ result: 'accepted' }));
        } finally {
          unsubscribe();
        }
      };

      expect(await rooms()).toHaveLength(baseline + 1);
      if (cycle === 1) {
        // A lobby with no humans still lives until its original grace expires.
        await host.leave();
        await vi.waitFor(() => expect(room.state.crew.size).toBe(0));
        now += LOBBY_EXPIRATION_MS - 1;
        expect(room.expireLobbyIfDue()).toBe(false);
        expect(await rooms()).toHaveLength(baseline + 1);
        now++;
      } else {
        await send({ scope: 'lobby', requestId: 'role', intent: { kind: 'select-role', role: 'engineer' } });
        await send({ scope: 'lobby', requestId: 'ready', intent: { kind: 'set-ready', ready: true } });
        await send({ scope: 'lobby', requestId: 'launch', intent: { kind: 'launch-round' } });
        const roundId = room.state.roundId!;
        const timer = schedule.mock.results[0]?.value;
        if (!timer) throw new Error('Expected a round timer');
        expect(room.clock.delayed).toHaveLength(1);
        for (let tick = 0; tick < 2; tick++) {
          now += 1_000;
          timer.tick(1_000);
        }
        await waitForRoomState(host, (state) => state.elapsedTicks === 2);
        await send({ scope: 'round', roundId, requestId: 'cool', intent: { kind: 'cool' } });
        await host.leave();
      }

      const code = await fetch(`${harness.origin}${ROOM_CODE_PATH}?code=${roomCode}`);
      // The lobby lookup drives expiry even with the simulation clock frozen.
      if (cycle === 1) expect(code.status).toBe(404);
      await code.text();
      await vi.waitFor(async () => {
        expect(await rooms()).toHaveLength(baseline);
        expect(room.clock.running).toBe(false);
        expect(room.clock.delayed).toHaveLength(0);
      });
      await room.disconnect();
      await room.disconnect();
      expect(disposed).toHaveBeenCalledTimes(1);
      const retired = await fetch(`${harness.origin}${ROOM_CODE_PATH}?code=${roomCode}`);
      expect(retired.status).toBe(404);
      await expect(retired.json()).resolves.toEqual({ error: 'expired-room-code' });
    }
  } finally {
    clock.mockRestore();
    await harness.close();
  }
}, 10_000);

it('revokes held and connected sessions and ignores obsolete callbacks as disposal starts', async () => {
  const harness = await startMultiplayerHarness({}, () => 0);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, options);
    let actionGeneration: string | undefined;
    host.onMessage<string>(ACTION_GENERATION_MESSAGE, (generation) => { actionGeneration = generation; });
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    host.onMessage(ACTION_ACKNOWLEDGEMENT_MESSAGE, () => {});
    guest.onMessage(ACTION_ACKNOWLEDGEMENT_MESSAGE, () => {});
    const room = matchMaker.getLocalRoomById(host.roomId);
    if (!(room instanceof ReactorRescueRoom)) throw new Error('Expected the production room');
    vi.spyOn(room.clock, 'tick').mockImplementation(() => {});
    const schedule = vi.spyOn(room.clock, 'setInterval');
    const disposed = vi.spyOn(room, 'onDispose');
    const send = (requestId: string, intent: Extract<ActionRequest, { scope: 'lobby' }>['intent']) =>
      sendGameplayAction(host, { scope: 'lobby', requestId, intent });
    send('role', { kind: 'select-role', role: 'engineer' });
    sendGameplayAction(guest, { scope: 'lobby', requestId: 'guest-role', intent: { kind: 'select-role', role: 'operator' } });
    send('ready', { kind: 'set-ready', ready: true });
    sendGameplayAction(guest, { scope: 'lobby', requestId: 'guest-ready', intent: { kind: 'set-ready', ready: true } });
    await waitForRoomState(host, (state) => state.lobbyReady);
    send('launch', { kind: 'launch-round' });
    const active = await waitForRoomState(host, (state) => state.phase === 'active');
    expect(actionGeneration).toEqual(expect.any(String));
    const guestSeat = [...active.crew.keys()].find((id) => id !== active.hostSeatId)!;
    const oldGuest = room.clients.get(guest.sessionId);
    const oldHost = room.clients.get(host.sessionId);
    if (!(oldGuest instanceof WebSocketClient) || !(oldHost instanceof WebSocketClient)) {
      throw new Error('Expected both WebSocket clients');
    }
    const staleFrame = oldHost.ref.listeners('message').at(-1)!;
    const staleTick = schedule.mock.calls[0]?.[0];
    if (!staleTick) throw new Error('Expected a captured round callback');
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const cancelled = vi.spyOn(globalThis, 'clearTimeout');
    try {
      guest.reconnection.enabled = false;
      oldGuest.ref.terminate();
      await waitForRoomState(host, (state) => state.crew.get(guestSeat)?.connected === false);
      const holdTimerIndex = timers.mock.calls.findIndex(([, delay]) => delay === DISCONNECTED_SEAT_GRACE_MS);
      const holdTimer = timers.mock.results[holdTimerIndex]?.value;
      expect(holdTimer).toBeDefined();
      expect(room.hasReservedSeat(oldGuest.sessionId, oldGuest.reconnectionToken)).toBe(true);

      const before = room.state.toJSON();
      const first = room.disconnect();
      expect(room.disconnect()).toBe(first);
      expect(room.hasReservedSeat(oldGuest.sessionId, oldGuest.reconnectionToken)).toBe(false);
      expect(() => room.checkAdmission()).toThrow('admission-unavailable');
      staleTick();
      staleFrame(getMessageBytes.raw(Protocol.ROOM_DATA, ACTION_MESSAGE, {
        scope: 'round', roundId: active.roundId, requestId: 'obsolete', actionGeneration, intent: { kind: 'cool' },
      }));
      room.onBeforePatch();
      expect(room.state.toJSON()).toEqual(before);
      await first;
      expect(cancelled).toHaveBeenCalledWith(holdTimer);
      expect(disposed).toHaveBeenCalledTimes(1);
      expect(room.clients).toHaveLength(0);
      expect(room.clock.delayed).toHaveLength(0);
      expect(room.clock.running).toBe(false);
      expect(matchMaker.getLocalRoomById(room.roomId)).toBeUndefined();
    } finally {
      cancelled.mockRestore();
      timers.mockRestore();
    }
  } finally {
    await harness.close();
  }
});
