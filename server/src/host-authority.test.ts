import { matchMaker } from '@colyseus/core';
import type { Room } from '@colyseus/sdk';
import { WebSocketClient } from '@colyseus/ws-transport';
import { expect, it, vi } from 'vitest';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ACTION_MESSAGE, IDENTITY_CLAIM_MATCHMAKE_CODE,
  MULTIPLAYER_PROTOCOL_VERSION, REACTOR_RESCUE_ROOM, type ActionAcknowledgement, type LobbyIntent,
} from '../../shared/src/multiplayer.ts';
import { startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { DISCONNECTED_SEAT_GRACE_MS, ReactorRescueRoom } from './reactor-rescue-room.ts';
import type { SynchronizedRoomState } from './room-state.ts';

type ClientRoom = Room<unknown, SynchronizedRoomState>;

function productionRoom(roomId: string) {
  const room = matchMaker.getLocalRoomById(roomId);
  if (!(room instanceof ReactorRescueRoom)) throw new Error('Expected production room');
  return room;
}

async function sendLobbyIntent(client: ClientRoom, intent: LobbyIntent, extra: Record<string, unknown> = {}) {
  let result: ActionAcknowledgement | undefined;
  const unsubscribe = client.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (ack) => { result = ack; });
  try {
    client.send(ACTION_MESSAGE, { scope: 'lobby', requestId: 'host-check', intent, ...extra });
    await vi.waitFor(() => expect(result).toBeDefined());
    return result!;
  } finally {
    unsubscribe();
  }
}

function setCapacity(client: ClientRoom, crewSize: 2 | 3 | 4, extra?: Record<string, unknown>) {
  return sendLobbyIntent(client, { kind: 'set-crew-size', crewSize }, extra);
}

it('syncs the initial host and successor and rejects the returning previous host', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const second = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const third = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const room = productionRoom(host.roomId);
    const [hostSeat, successor] = [...room.state.crew.keys()];
    const oldConnection = room.clients.find((client) => client.sessionId === host.sessionId)!;
    expect(hostSeat).toBeDefined();
    expect(successor).toBeDefined();
    for (const client of [host, second, third]) {
      await waitForRoomState(client, (state) => state.crew?.size === 3 && state.hostSeatId === hostSeat);
    }
    expect(await setCapacity(third, 3)).toMatchObject({ result: 'rejected', code: 'host-required' });
    expect(await setCapacity(third, 3, { hostSeatId: hostSeat }))
      .toMatchObject({ result: 'rejected', code: 'identity-claim-not-allowed' });
    await expect(harness.joinRoom(host.roomId, { protocolVersion: MULTIPLAYER_PROTOCOL_VERSION, hostSeatId: hostSeat }))
      .rejects.toMatchObject({ code: IDENTITY_CLAIM_MATCHMAKE_CODE });
    expect(await setCapacity(host, 3)).toMatchObject({ result: 'accepted' });
    expect(room.isHost(oldConnection)).toBe(true);

    await host.leave();
    await Promise.all([second, third].map((client) => waitForRoomState(client, (state) =>
      state.hostSeatId === successor && state.crew?.size === 2 && !state.crew.has(hostSeat!))));
    expect(room.isHost(oldConnection)).toBe(false);
    expect(await setCapacity(second, 4)).toMatchObject({ result: 'accepted' });
    const returned = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    await waitForRoomState(returned, (state) => state.hostSeatId === successor && state.crew?.size === 3);
    expect(await setCapacity(returned, 3)).toMatchObject({ result: 'rejected', code: 'host-required' });
    expect(await setCapacity(third, 3)).toMatchObject({ result: 'rejected', code: 'host-required' });
    expect(room.state.crewSize).toBe(4);
  } finally {
    await harness.close();
  }
});

it('skips disconnected and bot seats, clears a vacant host seat, and fills the vacancy on a new join', async () => {
  const harness = await startMultiplayerHarness({});
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const unavailable = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    expect(await sendLobbyIntent(host, { kind: 'add-bot' })).toMatchObject({ result: 'accepted' });
    const eligible = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    host.reconnection.enabled = false;
    const room = productionRoom(host.roomId);
    const [oldHost, unavailableSeat, botSeat, eligibleSeat] = [...room.state.crew.keys()];
    room.state.crew.get(unavailableSeat!)!.connected = false;
    expect(room.state.crew.get(botSeat!)?.isBot).toBe(true);
    expect(room.state.hostSeatId).toBe(oldHost);
    const socket = room.clients.find((client) => client.sessionId === host.sessionId);
    if (!(socket instanceof WebSocketClient)) throw new Error('Expected the host WebSocket');
    socket.ref.terminate();
    await waitForRoomState(eligible, (state) =>
      state.hostSeatId === oldHost && state.crew?.get(oldHost!)?.connected === false);
    expect(await setCapacity(eligible, 3)).toMatchObject({ result: 'rejected', code: 'host-required' });
    now = DISCONNECTED_SEAT_GRACE_MS;
    await Promise.all([unavailable, eligible].map((client) => waitForRoomState(client, (state) =>
      state.crew?.size === 3 && state.hostSeatId === eligibleSeat)));
    expect(await setCapacity(eligible, 3)).toMatchObject({ result: 'accepted' });

    await eligible.leave();
    await waitForRoomState(unavailable, (state) => state.crew?.size === 2 && state.hostSeatId === undefined);
    expect(await setCapacity(unavailable, 2)).toMatchObject({ result: 'rejected', code: 'seat-not-eligible' });
    const newcomer = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const newState = await waitForRoomState(newcomer, (state) => state.crew?.size === 3 && state.hostSeatId !== undefined);
    expect(newState.crew.get(newState.hostSeatId!)?.joinOrder).toBe(5);
    expect(await setCapacity(newcomer, 4)).toMatchObject({ result: 'accepted' });
  } finally {
    clock.mockRestore();
    await harness.close();
  }
});
