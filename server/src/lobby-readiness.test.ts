import { matchMaker } from '@colyseus/core';
import type { Room } from '@colyseus/sdk';
import { expect, it, vi } from 'vitest';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ACTION_MESSAGE, REACTOR_RESCUE_ROOM, type ActionAcknowledgement,
} from '../../shared/src/multiplayer.ts';
import { startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { ReactorRescueRoom } from './reactor-rescue-room.ts';
import { CrewSeatState, type SynchronizedRoomState } from './room-state.ts';

type ClientRoom = Room<unknown, SynchronizedRoomState>;

async function lobbyAction(client: ClientRoom, intent: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  let result: ActionAcknowledgement | undefined;
  const unsubscribe = client.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (ack) => { result = ack; });
  try {
    client.send(ACTION_MESSAGE, { scope: 'lobby', requestId: 'readiness-check', intent, ...extra });
    await vi.waitFor(() => expect(result).toBeDefined());
    return result!;
  } finally {
    unsubscribe();
  }
}

function productionRoom(roomId: string) {
  const room = matchMaker.getLocalRoomById(roomId);
  if (!(room instanceof ReactorRescueRoom)) throw new Error('Expected production room');
  return room;
}

it('syncs ready and not-ready transitions and resets readiness after a role change', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const room = productionRoom(host.roomId);
    const hostSeat = room.state.hostSeatId!;
    const guestSeat = [...room.state.crew.keys()].find((seat) => seat !== hostSeat)!;
    const clients = [host, guest];
    async function expectReadiness(hostReady: boolean, guestReady: boolean, lobbyReady: boolean) {
      expect(room.isLobbyReady()).toBe(lobbyReady);
      await Promise.all(clients.map((client) => waitForRoomState(client, (state) => state.lobbyReady === lobbyReady
        && state.crew?.get(hostSeat)?.ready === hostReady && state.crew.get(guestSeat)?.ready === guestReady)));
    }

    expect(await lobbyAction(host, { kind: 'set-ready', ready: true })).toMatchObject({ result: 'rejected', code: 'role-required' });
    expect(await lobbyAction(host, { kind: 'set-ready', ready: false })).toMatchObject({ result: 'accepted' });
    expect(await lobbyAction(host, { kind: 'select-role', role: 'technician' })).toMatchObject({ result: 'accepted' });
    expect(await lobbyAction(host, { kind: 'set-ready', ready: true })).toMatchObject({ result: 'accepted' });
    await expectReadiness(true, false, false);

    expect(await lobbyAction(guest, { kind: 'select-role', role: 'commander' })).toMatchObject({ result: 'accepted' });
    expect(await lobbyAction(guest, { kind: 'set-ready', ready: true })).toMatchObject({ result: 'accepted' });
    await expectReadiness(true, true, true);
    expect(await lobbyAction(guest, { kind: 'set-ready', ready: false })).toMatchObject({ result: 'accepted' });
    await expectReadiness(true, false, false);
    expect(await lobbyAction(guest, { kind: 'set-ready', ready: true })).toMatchObject({ result: 'accepted' });
    await expectReadiness(true, true, true);
    expect(await lobbyAction(guest, { kind: 'select-role', role: 'operator' })).toMatchObject({ result: 'accepted' });
    await expectReadiness(true, false, false);
  } finally {
    await harness.close();
  }
});

it('rejects forged identities, invalid values, and out-of-phase requests without changing either seat', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const room = productionRoom(host.roomId);
    await lobbyAction(host, { kind: 'select-role', role: 'engineer' });
    expect(await lobbyAction(host, { kind: 'set-ready', ready: true })).toMatchObject({ result: 'accepted' });
    const before = room.state.toJSON().crew;
    const hostSeat = room.state.hostSeatId!;
    for (const extra of [{ seatId: hostSeat }, { playerId: before[hostSeat]?.playerId }, { sessionId: host.sessionId }]) {
      expect(await lobbyAction(guest, { kind: 'set-ready', ready: false }, extra))
        .toMatchObject({ result: 'rejected', code: 'identity-claim-not-allowed' });
    }
    for (const ready of [undefined, 'true', 1, null]) {
      expect(await lobbyAction(guest, { kind: 'set-ready', ready })).toMatchObject({ result: 'rejected', code: 'invalid-payload' });
    }
    for (const phase of ['active', 'summary'] as const) {
      room.state.phase = phase;
      expect(await lobbyAction(host, { kind: 'set-ready', ready: false })).toMatchObject({ result: 'rejected', code: 'wrong-phase' });
      expect(room.isLobbyReady()).toBe(false);
    }
    expect(room.state.toJSON().crew).toEqual(before);
  } finally {
    await harness.close();
  }
});

it('derives eligibility from connected and assigned humans, with no minimum beyond one human', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const room = productionRoom(host.roomId);
    const hostSeat = room.state.hostSeatId!;
    const seat = room.state.crew.get(hostSeat)!;

    await lobbyAction(host, { kind: 'select-role', role: 'engineer' });
    expect(await lobbyAction(host, { kind: 'set-ready', ready: true })).toMatchObject({ result: 'accepted' });
    await waitForRoomState(host, (state) => state.lobbyReady === true);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    await Promise.all([host, guest].map((client) => waitForRoomState(client, (state) => state.crew?.size === 2 && state.lobbyReady === false)));
    await guest.leave();
    await waitForRoomState(host, (state) => state.crew?.size === 1 && state.lobbyReady === true);

    room.state.crew.set('bot-fixture', new CrewSeatState({ isBot: true }));
    expect(room.isLobbyReady()).toBe(true);
    seat.connected = false;
    expect(room.isLobbyReady()).toBe(false);
    expect(await lobbyAction(host, { kind: 'set-ready', ready: true })).toMatchObject({ result: 'rejected', code: 'seat-not-eligible' });
    seat.connected = true;
    seat.role = undefined;
    expect(room.isLobbyReady()).toBe(false);
    room.state.crew.delete(hostSeat);
    expect(room.isLobbyReady()).toBe(false);
  } finally {
    await harness.close();
  }
});
