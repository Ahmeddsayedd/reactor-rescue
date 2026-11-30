import { expect, it, vi } from 'vitest';
import { createRoomConnection } from '../../client/src/room-connection.ts';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ACTION_MESSAGE, IDENTITY_CLAIM_MATCHMAKE_CODE,
  MULTIPLAYER_PROTOCOL_VERSION, REACTOR_RESCUE_ROOM, type ActionAcknowledgement,
} from '../../shared/src/multiplayer.ts';
import { startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { validateDisplayName } from './display-name.ts';
import type { SynchronizedRoomState } from './room-state.ts';

it('normalizes Unicode names and enforces the normalized and raw limits', () => {
  expect(validateDisplayName('  Jose\u0301\u00A0  D’Alba  ')).toEqual({ displayName: 'José D’Alba' });
  expect(validateDisplayName('𐐀'.repeat(24))).toEqual({ displayName: '𐐀'.repeat(24) });
  expect(validateDisplayName('A'.repeat(25))).toEqual({ code: 'display-name-too-long' });
  expect(validateDisplayName(' '.repeat(128) + 'A')).toEqual({ code: 'display-name-too-long' });
  for (const malformed of ['', '   ', 123, '---', 'A\nB', 'A\u202eB', '<script>', 'A\ud800']) {
    expect(validateDisplayName(malformed)).toEqual({ code: 'invalid-display-name' });
  }
});

it('binds public IDs to each connection and isolates renames and departures', async () => {
  const harness = await startMultiplayerHarness({});
  const adapter = createRoomConnection(harness.origin);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const other = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const hostState = await waitForRoomState(host, (state) => state.crew?.size === 1);
    const otherState = await waitForRoomState(other, (state) => state.crew?.size === 1);
    const hostSeat = [...hostState.crew.keys()][0]!;
    const otherSeat = [...otherState.crew.keys()][0]!;
    const hostId = hostState.crew.get(hostSeat)?.playerId;
    const otherId = otherState.crew.get(otherSeat)?.playerId;
    expect(await adapter.join(host.roomId)).toBe(true);
    const roster = await waitForRoomState(host, (state) => state.crew?.size === 2);
    const guestSeat = [...roster.crew.keys()].find((seat) => seat !== hostSeat)!;
    const guestId = roster.crew.get(guestSeat)?.playerId;
    const ids = [hostSeat, hostId, guestSeat, guestId, otherSeat, otherId];
    expect(ids).toEqual(Array(6).fill(expect.stringMatching(/^[\da-f-]{36}$/)));
    expect(new Set(ids).size).toBe(6);
    expect(roster.crew.get(guestSeat)).toMatchObject({ displayName: 'Player 2', connected: true });
    const publicState = JSON.stringify(roster.toJSON());
    expect(publicState).not.toContain(host.sessionId);
    expect(publicState).not.toContain(host.reconnectionToken);

    expect(adapter.sendAction({ scope: 'lobby', requestId: 'rename', intent: { kind: 'set-display-name', displayName: '  Jose\u0301   Ruiz  ' } })).toBe(true);
    await vi.waitFor(() => expect(adapter.getSnapshot()).toMatchObject({
      status: 'connected', lastActionAcknowledgement: { scope: 'lobby', requestId: 'rename', result: 'accepted' },
      state: { crew: { [guestSeat]: { displayName: 'José Ruiz', playerId: guestId } } },
    }));
    const updated = await waitForRoomState(host, (state) => state.crew?.get(guestSeat)?.displayName === 'José Ruiz');
    expect(updated.crew.get(hostSeat)?.displayName).toBe('Player 1');
    expect(other.state.crew.get(otherSeat)?.displayName).toBe('Player 1');

    await adapter.leave();
    await waitForRoomState(host, (state) => state.crew?.size === 1 && !state.crew.has(guestSeat));
    expect(await adapter.join(host.roomId)).toBe(true);
    const rejoined = await waitForRoomState(host, (state) => state.crew?.size === 2);
    expect(rejoined.crew.has(guestSeat)).toBe(false);
    expect([...rejoined.crew.values()].map((seat) => seat.playerId)).not.toContain(guestId);
  } finally {
    try {
      await adapter.leave();
    } finally {
      await harness.close();
    }
  }
});

it('rejects claimed identities and invalid names without changing the roster', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const initial = await waitForRoomState(host, (state) => state.crew?.size === 1);
    const seatId = [...initial.crew.keys()][0]!;
    const playerId = initial.crew.get(seatId)?.playerId;
    await expect(harness.joinRoom(host.roomId, { protocolVersion: MULTIPLAYER_PROTOCOL_VERSION, seatId, playerId }))
      .rejects.toMatchObject({ code: IDENTITY_CLAIM_MATCHMAKE_CODE, message: 'identity-claim-not-allowed' });

    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const roster = await waitForRoomState(host, (state) => state.crew?.size === 2);
    const before = roster.toJSON();
    const acknowledgements: ActionAcknowledgement[] = [];
    guest.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (ack) => acknowledgements.push(ack));
    const rename = { kind: 'set-display-name', displayName: 'Intruder' };
    const rejected = [
      [{ intent: rename, seatId }, 'identity-claim-not-allowed'],
      [{ intent: { ...rename, playerId } }, 'identity-claim-not-allowed'],
      [{ intent: rename, sessionId: host.sessionId }, 'identity-claim-not-allowed'],
      [{ intent: { ...rename, displayName: '  ' } }, 'invalid-display-name'],
      [{ intent: { ...rename, displayName: 42 } }, 'invalid-display-name'],
      [{ intent: { ...rename, displayName: 'A'.repeat(25) } }, 'display-name-too-long'],
    ] as const;
    for (const [index, [payload, code]] of rejected.entries()) {
      const requestId = String(index);
      guest.send(ACTION_MESSAGE, { scope: 'lobby', requestId, ...payload });
      await vi.waitFor(() => expect(acknowledgements[index]).toEqual({ scope: 'lobby', requestId, result: 'rejected', code }));
    }
    expect(host.state.toJSON()).toEqual(before);
    expect(guest.state.toJSON()).toEqual(before);
  } finally {
    await harness.close();
  }
});
