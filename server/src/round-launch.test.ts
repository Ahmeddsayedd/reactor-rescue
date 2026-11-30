import { matchMaker } from '@colyseus/core';
import { Client, type Room, type SeatReservation } from '@colyseus/sdk';
import { expect, it, vi } from 'vitest';
import { createRoomConnection } from '../../client/src/room-connection.ts';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ACTION_MESSAGE, ADMISSION_UNAVAILABLE_MATCHMAKE_CODE,
  MULTIPLAYER_PROTOCOL_VERSION, REACTOR_RESCUE_ROOM, type ActionAcknowledgement,
} from '../../shared/src/multiplayer.ts';
import { startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { ReactorRescueRoom } from './reactor-rescue-room.ts';
import type { SynchronizedRoomState } from './room-state.ts';

type ClientRoom = Room<unknown, SynchronizedRoomState>;

type TestAction = { requestId: string; intent: Record<string, unknown> };

async function sendActions(client: ClientRoom, ...actions: TestAction[]) {
  const replies: ActionAcknowledgement[] = [];
  const unsubscribe = client.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (ack) => replies.push(ack));
  try {
    for (const action of actions) client.send(ACTION_MESSAGE, { scope: 'lobby', ...action });
    await vi.waitFor(() => expect(replies).toHaveLength(actions.length));
    return replies;
  } finally {
    unsubscribe();
  }
}

const launch = { requestId: 'launch', intent: { kind: 'launch-round' } };

async function ready(client: ClientRoom, role: string) {
  const replies = await sendActions(client,
    { requestId: 'role', intent: { kind: 'select-role', role } },
    { requestId: 'ready', intent: { kind: 'set-ready', ready: true } },
  );
  expect(replies.map((reply) => reply.result)).toEqual(['accepted', 'accepted']);
}

it('launches one round across two clients despite duplicate and back-to-back requests', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    await ready(host, 'technician');
    await ready(guest, 'commander');
    const reservationResponse = await fetch(`${harness.origin}/matchmake/joinById/${host.roomId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocolVersion: MULTIPLAYER_PROTOCOL_VERSION }),
    });
    expect(reservationResponse.ok).toBe(true);
    const reservation: SeatReservation = await reservationResponse.json();

    const replies = await sendActions(host, launch, launch, { ...launch, requestId: 'parallel' });
    expect(replies).toEqual([
      { scope: 'lobby', requestId: 'launch', result: 'accepted' },
      { scope: 'lobby', requestId: 'launch', result: 'rejected', code: 'wrong-phase' },
      { scope: 'lobby', requestId: 'parallel', result: 'rejected', code: 'wrong-phase' },
    ]);
    const [hostState, guestState] = await Promise.all([host, guest].map((client) => waitForRoomState(client, (state) =>
      state.phase === 'active' && !!state.roundId)));
    expect(hostState?.roundId).toMatch(/^[\da-f-]{36}$/);
    expect(guestState?.toJSON()).toEqual(hostState?.toJSON());
    expect(hostState?.crew.size).toBe(2);
    expect(hostState?.lobbyReady).toBe(false);
    expect(hostState?.elapsedTicks).toBe(0);
    const active = hostState?.toJSON();
    expect(await sendActions(host, launch)).toEqual([expect.objectContaining({ result: 'rejected', code: 'wrong-phase' })]);
    await expect(harness.joinRoom(host.roomId)).rejects.toMatchObject({ code: ADMISSION_UNAVAILABLE_MATCHMAKE_CODE });
    await expect(new Client(harness.origin).consumeSeatReservation(reservation))
      .rejects.toMatchObject({ code: ADMISSION_UNAVAILABLE_MATCHMAKE_CODE });
    expect(host.state.toJSON()).toEqual(active);

    const solo = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    await ready(solo, 'technician');
    expect(await sendActions(solo, launch)).toEqual([expect.objectContaining({ result: 'accepted' })]);
    const soloState = await waitForRoomState(solo, (state) => state.phase === 'active' && !!state.roundId);
    expect(soloState.roundId).not.toBe(hostState?.roundId);
    expect(soloState.crew.size).toBe(1);
  } finally {
    await harness.close();
  }
});

it('rejects unauthorized, malformed, unready, and invalid-crew launches without mutation', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const localRoom = matchMaker.getLocalRoomById(host.roomId);
    if (!(localRoom instanceof ReactorRescueRoom)) throw new Error('Expected production room');
    const room = localRoom;

    async function expectRejected(client: ClientRoom, code: string, action: TestAction = launch) {
      const before = room.state.toJSON();
      expect(await sendActions(client, action)).toEqual([expect.objectContaining({ result: 'rejected', code })]);
      expect(room.state.toJSON()).toEqual(before);
    }

    await ready(host, 'engineer');
    await expectRejected(guest, 'host-required');
    await expectRejected(host, 'lobby-not-ready');
    await ready(guest, 'operator');
    await waitForRoomState(host, (state) => state.lobbyReady === true);
    await expectRejected(guest, 'host-required');
    await expectRejected(host, 'invalid-payload', { ...launch, intent: { ...launch.intent, roundId: 'forged' } });

    const guestSeat = [...room.state.crew.entries()].find(([id]) => id !== room.state.hostSeatId)?.[1];
    if (!guestSeat) throw new Error('Expected a guest seat');
    guestSeat.role = 'engineer';
    await expectRejected(host, 'role-unavailable');
    guestSeat.role = 'operator';
    const extra = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    await ready(extra, 'commander');
    await waitForRoomState(host, (state) => state.lobbyReady === true);
    room.state.crewSize = 2;
    await expectRejected(host, 'capacity-below-occupancy');
    expect(room.state.phase).toBe('lobby');
    expect(room.state.roundId).toBeUndefined();
  } finally {
    await harness.close();
  }
});

it('identifies each adapter connection by its own public seat and follows host transfer', async () => {
  const harness = await startMultiplayerHarness({});
  const host = createRoomConnection(harness.origin);
  const guest = createRoomConnection(harness.origin);
  try {
    expect(await host.create()).toBe(true);
    const hostSnapshot = host.getSnapshot();
    if (hostSnapshot.status !== 'connected') throw new Error('Expected a connected host');
    expect(await guest.join(hostSnapshot.roomId)).toBe(true);
    const lobby = matchMaker.getLocalRoomById(hostSnapshot.roomId);
    if (!(lobby instanceof ReactorRescueRoom)) throw new Error('Expected production room');
    const [hostSeat, guestSeat] = [...lobby.state.crew.keys()];
    await vi.waitFor(() => {
      expect(host.getSnapshot()).toMatchObject({ seatId: hostSeat, state: { hostSeatId: hostSeat } });
      expect(guest.getSnapshot()).toMatchObject({ seatId: guestSeat, state: { hostSeatId: hostSeat } });
    });
    await host.leave();
    await vi.waitFor(() => expect(guest.getSnapshot()).toMatchObject({ seatId: guestSeat, state: { hostSeatId: guestSeat } }));
  } finally {
    try { await Promise.all([host.leave(), guest.leave()]); } finally { await harness.close(); }
  }
});
