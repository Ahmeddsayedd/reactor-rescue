import { matchMaker } from '@colyseus/core';
import type { Room } from '@colyseus/sdk';
import { expect, it, vi } from 'vitest';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ACTION_MESSAGE, MULTIPLAYER_PROTOCOL_VERSION, REACTOR_RESCUE_ROOM, type ActionAcknowledgement,
} from '../../shared/src/multiplayer.ts';
import { startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { ReactorRescueRoom } from './reactor-rescue-room.ts';
import type { SynchronizedRoomState } from './room-state.ts';

async function selectRole(room: Room<unknown, SynchronizedRoomState>, requestId: string, role: unknown, extra: Record<string, unknown> = {}) {
  let result: ActionAcknowledgement | undefined;
  const unsubscribe = room.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (ack) => {
    if (ack.requestId === requestId) result = ack;
  });
  try {
    room.send(ACTION_MESSAGE, { scope: 'lobby', requestId, intent: { kind: 'select-role', role, ...extra } });
    await vi.waitFor(() => expect(result).toBeDefined());
    return result!;
  } finally {
    unsubscribe();
  }
}

it('syncs two independent role choices and clears readiness only when the role changes', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, {
      protocolVersion: MULTIPLAYER_PROTOCOL_VERSION, crewSize: 2,
    });
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const room = matchMaker.getLocalRoomById(host.roomId);
    if (!(room instanceof ReactorRescueRoom)) throw new Error('Expected production room');
    const hostSeat = room.state.hostSeatId!;
    const guestSeat = [...room.state.crew.keys()].find((seat) => seat !== hostSeat)!;
    const hostState = room.state.crew.get(hostSeat)!;
    const guestState = room.state.crew.get(guestSeat)!;
    hostState.ready = true;
    guestState.ready = true;

    expect(await selectRole(host, 'host-first', 'technician')).toMatchObject({ result: 'accepted' });
    expect(await selectRole(guest, 'guest-first', 'commander')).toMatchObject({ result: 'accepted' });
    const both = await Promise.all([host, guest].map((client) => waitForRoomState(client, (state) =>
      state.crew?.get(hostSeat)?.role === 'technician' && state.crew.get(guestSeat)?.role === 'commander')));
    for (const state of both) {
      expect(state.toJSON().crew).toMatchObject({
        [hostSeat]: { role: 'technician', ready: false }, [guestSeat]: { role: 'commander', ready: false },
      });
    }

    hostState.ready = true;
    expect(await selectRole(host, 'same-role', 'technician')).toMatchObject({ result: 'accepted' });
    expect(hostState.ready).toBe(true);
    expect(await selectRole(host, 'switch-role', 'operator')).toMatchObject({ result: 'accepted' });
    await Promise.all([host, guest].map((client) => waitForRoomState(client, (state) =>
      state.crew?.get(hostSeat)?.role === 'operator' && state.crew.get(hostSeat)?.ready === false)));
    expect(guestState.role).toBe('commander');
  } finally {
    await harness.close();
  }
});

it('allows exactly one simultaneous claim and releases the role when its holder leaves', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const clients = [host, guest];
    const results = await Promise.all(clients.map((client, index) => selectRole(client, `race-${index}`, 'engineer')));
    expect(results.filter((result) => result.result === 'accepted')).toHaveLength(1);
    expect(results.filter((result) => result.result === 'rejected')).toEqual([
      expect.objectContaining({ result: 'rejected', code: 'role-unavailable' }),
    ]);
    for (const client of clients) {
      const state = await waitForRoomState(client, (snapshot) => snapshot.crew !== undefined
        && [...snapshot.crew.values()].some((seat) => seat.role === 'engineer'));
      expect([...state.crew.values()].filter((seat) => seat.role === 'engineer')).toHaveLength(1);
    }
    const winner = results[0]?.result === 'accepted' ? host : guest;
    const remaining = winner === host ? guest : host;
    await winner.leave();
    await waitForRoomState(remaining, (state) => state.crew?.size === 1);
    expect(await selectRole(remaining, 'released', 'engineer')).toMatchObject({ result: 'accepted' });
  } finally {
    await harness.close();
  }
});

it('rejects invalid roles, forged identities, and non-lobby requests without changing either seat', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const room = matchMaker.getLocalRoomById(host.roomId);
    if (!(room instanceof ReactorRescueRoom)) throw new Error('Expected production room');
    expect(await selectRole(host, 'host-role', 'engineer')).toMatchObject({ result: 'accepted' });
    expect(await selectRole(guest, 'guest-role', 'operator')).toMatchObject({ result: 'accepted' });
    for (const seat of room.state.crew.values()) seat.ready = true;
    const before = room.state.toJSON().crew;

    expect(await selectRole(guest, 'taken', 'engineer')).toMatchObject({ result: 'rejected', code: 'role-unavailable' });
    for (const [index, role] of [undefined, 'Engineer', 'pilot', 12, { role: 'engineer' }].entries()) {
      expect(await selectRole(guest, `invalid-${index}`, role)).toMatchObject({ result: 'rejected', code: 'invalid-role' });
    }
    expect(await selectRole(guest, 'forged-seat', 'technician', { seatId: room.state.hostSeatId }))
      .toMatchObject({ result: 'rejected', code: 'identity-claim-not-allowed' });
    for (const phase of ['active', 'summary'] as const) {
      room.state.phase = phase;
      expect(await selectRole(guest, phase, 'commander')).toMatchObject({ result: 'rejected', code: 'wrong-phase' });
    }
    expect(room.state.toJSON().crew).toEqual(before);
  } finally {
    await harness.close();
  }
});
