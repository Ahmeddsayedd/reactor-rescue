import { matchMaker } from '@colyseus/core';
import { Client, type SeatReservation } from '@colyseus/sdk';
import { expect, it, vi } from 'vitest';
import { createRoomConnection } from '../../client/src/room-connection.ts';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ACTION_MESSAGE, ADMISSION_UNAVAILABLE_MATCHMAKE_CODE,
  INVALID_CAPACITY_MATCHMAKE_CODE, MULTIPLAYER_PROTOCOL_VERSION, REACTOR_RESCUE_ROOM, ROOM_FULL_MATCHMAKE_CODE,
  type ActionAcknowledgement,
} from '../../shared/src/multiplayer.ts';
import { startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { ReactorRescueRoom } from './reactor-rescue-room.ts';
import type { SynchronizedRoomState } from './room-state.ts';

const compatible = { protocolVersion: MULTIPLAYER_PROTOCOL_VERSION };

it.each([2, 3, 4])('enforces capacity %s across simultaneous joins', async (crewSize) => {
  const harness = await startMultiplayerHarness({});
  const inviteGuest = createRoomConnection(harness.origin);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, { ...compatible, crewSize });
    const other = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, { ...compatible, crewSize: 2 });
    const matches = await Promise.allSettled(Array.from({ length: 5 }, () => harness.joinRoom(host.roomId)));
    const joined = matches.filter((match) => match.status === 'fulfilled');
    expect(joined).toHaveLength(crewSize - 1);
    for (const match of matches) {
      if (match.status === 'rejected') expect(match.reason).toMatchObject({ code: ROOM_FULL_MATCHMAKE_CODE, message: 'room-full' });
    }
    const state = await waitForRoomState(host, (snapshot) => snapshot.crew?.size === crewSize);
    expect(state.crewSize).toBe(crewSize);
    expect(state.crew.has(state.hostSeatId!)).toBe(true);
    expect(await matchMaker.query({ roomId: host.roomId })).toEqual([expect.objectContaining({ clients: crewSize })]);
    expect((await waitForRoomState(other, (snapshot) => snapshot.crew?.size === 1)).crewSize).toBe(2);

    expect(await inviteGuest.joinByCode(state.roomCode!)).toBe(false);
    expect(inviteGuest.getSnapshot()).toMatchObject({ status: 'error', errorCode: 'room-full' });
    await joined[0]?.value.leave();
    await waitForRoomState(host, (snapshot) => snapshot.crew?.size === crewSize - 1);
    await vi.waitFor(() => expect(matchMaker.getLocalRoomById(host.roomId)?.locked).toBe(false));
    expect(await inviteGuest.joinByCode(state.roomCode!)).toBe(true);
  } finally {
    try { await inviteGuest.leave(); } finally { await harness.close(); }
  }
});

it('rejects invalid initial capacities before creating a room', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    for (const crewSize of [0, 1, 5, 2.5, '2', null, [], Number.MAX_SAFE_INTEGER]) {
      await expect(harness.createRoom(REACTOR_RESCUE_ROOM, { ...compatible, crewSize }))
        .rejects.toMatchObject({ code: INVALID_CAPACITY_MATCHMAKE_CODE, message: 'invalid-capacity' });
    }
    expect(await matchMaker.query({ name: REACTOR_RESCUE_ROOM })).toEqual([]);
  } finally {
    await harness.close();
  }
});

it('restricts capacity changes to the host and counts pending reservations during a reduction', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const before = await waitForRoomState(host, (state) => state.crew?.size === 2);
    const hostSeat = before.hostSeatId;
    const acks = new Map<string, ActionAcknowledgement>();
    for (const room of [host, guest]) room.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (ack) => acks.set(ack.requestId, ack));
    const change = async (room: typeof host, requestId: string, crewSize: number, expected: object) => {
      room.send(ACTION_MESSAGE, { scope: 'lobby', requestId, intent: { kind: 'set-crew-size', crewSize } });
      await vi.waitFor(() => expect(acks.get(requestId)).toEqual({ scope: 'lobby', requestId, ...expected }));
    };
    await change(guest, 'guest', 2, { result: 'rejected', code: 'host-required' });
    await change(host, 'invalid', 6, { result: 'rejected', code: 'invalid-capacity' });

    const response = await fetch(`${harness.origin}/matchmake/joinById/${host.roomId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(compatible),
    });
    expect(response.ok).toBe(true);
    const reservation: SeatReservation = await response.json();
    await change(host, 'shrink', 2, { result: 'rejected', code: 'capacity-below-occupancy' });
    expect(host.state.crewSize).toBe(4);
    const reservedGuest = await new Client(harness.origin).consumeSeatReservation(reservation);
    try {
      await change(host, 'fit', 3, { result: 'accepted' });
      await waitForRoomState(host, (state) => state.crewSize === 3 && state.crew?.size === 3);
      await expect(harness.joinRoom(host.roomId)).rejects.toMatchObject({ code: ROOM_FULL_MATCHMAKE_CODE });
    } finally {
      await reservedGuest.leave();
    }

    await host.leave();
    await waitForRoomState(guest, (state) => state.crew?.size === 1 && state.hostSeatId !== hostSeat);
    await change(guest, 'successor', 2, { result: 'accepted' });
    await waitForRoomState(guest, (state) => state.crewSize === 2);
  } finally {
    await harness.close();
  }
});

it('rejects fresh joins and unconsumed reservations when the round becomes active', async () => {
  const harness = await startMultiplayerHarness({});
  const guest = createRoomConnection(harness.origin);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const state = await waitForRoomState(host, (snapshot) => snapshot.crew?.size === 1);
    const response = await fetch(`${harness.origin}/matchmake/joinById/${host.roomId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(compatible),
    });
    expect(response.ok).toBe(true);
    const reservation: SeatReservation = await response.json();
    const room = matchMaker.getLocalRoomById(host.roomId);
    if (!(room instanceof ReactorRescueRoom)) throw new Error('Expected production room');
    room.state.phase = 'active';

    await expect(harness.joinRoom(host.roomId)).rejects.toMatchObject({ code: ADMISSION_UNAVAILABLE_MATCHMAKE_CODE });
    await expect(new Client(harness.origin).consumeSeatReservation(reservation))
      .rejects.toMatchObject({ code: ADMISSION_UNAVAILABLE_MATCHMAKE_CODE, message: 'admission-unavailable' });
    expect(await guest.joinByCode(state.roomCode!)).toBe(false);
    expect(guest.getSnapshot()).toMatchObject({ status: 'error', errorCode: 'admission-unavailable' });
    await vi.waitFor(async () => expect(await matchMaker.query({ roomId: host.roomId })).toEqual([expect.objectContaining({ clients: 1 })]));
    expect(room.state.crew.size).toBe(1);
  } finally {
    try { await guest.leave(); } finally { await harness.close(); }
  }
});
