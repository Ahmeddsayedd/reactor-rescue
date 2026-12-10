import { ErrorCode, matchMaker } from '@colyseus/core';
import { Client, type SeatReservation } from '@colyseus/sdk';
import { expect, it, vi } from 'vitest';
import { startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import {
  ACTION_MESSAGE, ADMISSION_UNAVAILABLE_MATCHMAKE_CODE, MULTIPLAYER_PROTOCOL_VERSION, REACTOR_RESCUE_ROOM,
} from '../../shared/src/multiplayer.ts';
import { normalizeRoomCode } from '../../shared/src/room-code.ts';
import { LOBBY_EXPIRATION_MS, ReactorRescueRoom } from './reactor-rescue-room.ts';
import type { SynchronizedRoomState } from './room-state.ts';

it('lets separate clients join by a normalized code and expires it on disposal', async () => {
  const harness = await startMultiplayerHarness({});
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  const lookup = (code: string) => fetch(`${harness.origin}/room-code?${new URLSearchParams({ code })}`);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const other = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const hostState = await waitForRoomState(host, (state) => !!state.roomCode);
    const otherState = await waitForRoomState(other, (state) => !!state.roomCode);
    const { roomCode } = hostState;
    if (!roomCode) throw new Error('Expected a room code');
    expect(normalizeRoomCode(roomCode)).toBe(roomCode);
    expect(otherState.roomCode).not.toBe(roomCode);

    const resolved = await lookup(` ${roomCode.toLowerCase()} `);
    expect(resolved.status).toBe(200);
    expect(resolved.headers.get('cache-control')).toBe('no-store');
    const result = await resolved.json() as { roomId: string };
    expect(result).toEqual({ roomId: host.roomId });
    const guest = await harness.joinRoom<SynchronizedRoomState>(result.roomId);
    expect(guest.sessionId).not.toBe(host.sessionId);
    await waitForRoomState(guest, (state) => state.roomCode === roomCode);

    const invalid = await lookup('OO0000');
    expect(invalid.status).toBe(400);
    await expect(invalid.json()).resolves.toEqual({ error: 'invalid-room-code' });
    const unknownCode = ['AAAAAA', 'BBBBBB', 'CCCCCC'].find((code) => code !== roomCode && code !== otherState.roomCode)!;
    const unknown = await lookup(unknownCode);
    expect(unknown.status).toBe(404);
    await expect(unknown.json()).resolves.toEqual({ error: 'unknown-room-code' });

    await host.leave();
    expect((await lookup(roomCode)).status).toBe(200);
    await guest.leave();
    const room = matchMaker.getLocalRoomById(host.roomId);
    await vi.waitFor(() => expect(room?.clients).toHaveLength(0));
    now = LOBBY_EXPIRATION_MS - 1;
    expect((await lookup(roomCode)).status).toBe(200);
    now++;
    await vi.waitFor(async () => {
      const expired = await lookup(roomCode);
      expect(expired.status).toBe(404);
      await expect(expired.json()).resolves.toEqual({ error: 'expired-room-code' });
    });
    const remaining = await lookup(otherState.roomCode ?? '');
    expect(remaining.status).toBe(200);
    await expect(remaining.json()).resolves.toEqual({ roomId: other.roomId });
  } finally {
    clock.mockRestore();
    await harness.close();
  }
});

it('creates production rooms with independent authoritative state', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const first = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const peer = await harness.joinRoom<SynchronizedRoomState>(first.roomId);
    const other = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    expect(peer.sessionId).not.toBe(first.sessionId);
    expect(other.roomId).not.toBe(first.roomId);

    for (const [room, crewSize] of [[first, 2], [peer, 2], [other, 1]] as const) {
      const state = await waitForRoomState(room, (snapshot) => snapshot.phase === 'lobby' && snapshot.crew?.size === crewSize);
      expect(state).toMatchObject({ temperature: 40, energy: 70, integrity: 90, elapsedTicks: 0, durationTicks: 180 });
      expect(state.roundId).toBeUndefined();
    }

    const room = matchMaker.getLocalRoomById(first.roomId);
    const otherRoom = matchMaker.getLocalRoomById(other.roomId);
    if (!(room instanceof ReactorRescueRoom) || !(otherRoom instanceof ReactorRescueRoom)) {
      throw new Error('Expected two production rooms');
    }
    expect(room.state.crew).not.toBe(otherRoom.state.crew);
    room.state.energy = 55;
    await Promise.all([first, peer].map((client) => waitForRoomState(client, (state) => state.energy === 55)));
    expect(otherRoom.state.energy).toBe(70);
    expect(other.state.energy).toBe(70);
  } finally {
    await harness.close();
  }
});

it('disposes an empty production room while another room keeps serving clients', async () => {
  const harness = await startMultiplayerHarness({});
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const first = await harness.createRoom(REACTOR_RESCUE_ROOM);
    const peer = await harness.joinRoom(first.roomId);
    const other = await harness.createRoom(REACTOR_RESCUE_ROOM);
    const room = matchMaker.getLocalRoomById(first.roomId);
    const otherRoom = matchMaker.getLocalRoomById(other.roomId);
    if (!room || !otherRoom) throw new Error('Expected two live rooms');
    room.clock.setTimeout(() => {}, 60_000);

    await first.leave();
    await vi.waitFor(() => expect(room.clients).toHaveLength(1));
    expect(room.clock.running).toBe(true);
    expect(room.clock.delayed).toHaveLength(1);
    await peer.leave();
    await vi.waitFor(() => expect(room.clients).toHaveLength(0));
    now = LOBBY_EXPIRATION_MS;
    await vi.waitFor(() => {
      expect(matchMaker.getLocalRoomById(first.roomId)).toBeUndefined();
      expect(room.clock.running).toBe(false);
      expect(room.clock.delayed).toHaveLength(0);
    });
    await expect(harness.joinRoom(first.roomId))
      .rejects.toMatchObject({ code: ErrorCode.MATCHMAKE_INVALID_ROOM_ID });

    expect(other.connection.isOpen).toBe(true);
    expect(otherRoom.clock.running).toBe(true);
    const newcomer = await harness.joinRoom<SynchronizedRoomState>(other.roomId);
    await waitForRoomState(newcomer, (state) => state.phase === 'lobby');
    const health = await fetch(`${harness.origin}/health`);
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toEqual({ status: 'ok' });

    await harness.stopServer();
    expect(other.connection.isOpen).toBe(false);
    expect(newcomer.connection.isOpen).toBe(false);
    expect(otherRoom.clock.running).toBe(false);
    expect(matchMaker.getLocalRoomById(other.roomId)).toBeUndefined();
  } finally {
    clock.mockRestore();
    await harness.close();
  }
});

it('cancels the empty-lobby deadline for a returning human and starts a fresh grace period after departure', async () => {
  const harness = await startMultiplayerHarness({});
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    await waitForRoomState(host, (state) => Boolean(state.roomCode));
    const room = matchMaker.getLocalRoomById(host.roomId);
    if (!(room instanceof ReactorRescueRoom)) throw new Error('Expected a live production room');
    await host.leave();
    await vi.waitFor(() => expect(room.state.crew.size).toBe(0));

    now = LOBBY_EXPIRATION_MS - 1;
    const replacement = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    await waitForRoomState(replacement, (state) => Boolean(state.hostSeatId));
    replacement.send(ACTION_MESSAGE, { scope: 'lobby', requestId: 'bot', intent: { kind: 'add-bot' } });
    await waitForRoomState(replacement, (state) => state.crew.size === 2);
    now = 2 * LOBBY_EXPIRATION_MS;
    room.onBeforePatch();
    expect(replacement.connection.isOpen).toBe(true);

    await replacement.leave();
    await vi.waitFor(() => expect(room.state.hostSeatId).toBeUndefined());
    expect([...room.state.crew.values()]).toEqual([expect.objectContaining({ isBot: true })]);
    now = 3 * LOBBY_EXPIRATION_MS - 1;
    expect(room.expireLobbyIfDue()).toBe(false);
    now++;
    expect(room.expireLobbyIfDue()).toBe(true);
    expect(room.expireLobbyIfDue()).toBe(false);
    await vi.waitFor(() => expect(matchMaker.getLocalRoomById(host.roomId)).toBeUndefined());
  } finally {
    clock.mockRestore();
    await harness.close();
  }
});

it('rejects new and reserved joins at the deadline before the next room patch', async () => {
  const harness = await startMultiplayerHarness({});
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const state = await waitForRoomState(host, (snapshot) => Boolean(snapshot.roomCode));
    const room = matchMaker.getLocalRoomById(host.roomId);
    if (!(room instanceof ReactorRescueRoom)) throw new Error('Expected a live production room');
    const response = await fetch(`${harness.origin}/matchmake/joinById/${host.roomId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocolVersion: MULTIPLAYER_PROTOCOL_VERSION }),
    });
    expect(response.ok).toBe(true);
    const reservation: SeatReservation = await response.json();
    await host.leave();
    await vi.waitFor(() => expect(room.state.crew.size).toBe(0));
    room.patchRate = null;
    now = LOBBY_EXPIRATION_MS;
    await Promise.all([
      expect(harness.joinRoom(host.roomId)).rejects.toMatchObject({ code: ADMISSION_UNAVAILABLE_MATCHMAKE_CODE }),
      expect(new Client(harness.origin).consumeSeatReservation(reservation))
        .rejects.toMatchObject({ code: ADMISSION_UNAVAILABLE_MATCHMAKE_CODE }),
    ]);
    expect(room.state.crew.size).toBe(0);

    const expired = await fetch(`${harness.origin}/room-code?code=${state.roomCode}`);
    expect(expired.status).toBe(404);
    await expect(expired.json()).resolves.toEqual({ error: 'expired-room-code' });
    await vi.waitFor(() => expect(matchMaker.getLocalRoomById(host.roomId)).toBeUndefined());
  } finally {
    clock.mockRestore();
    await harness.close();
  }
});

it('expires a newly created lobby whose creator never consumes its reservation', async () => {
  const harness = await startMultiplayerHarness({});
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const response = await fetch(`${harness.origin}/matchmake/create/${REACTOR_RESCUE_ROOM}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocolVersion: MULTIPLAYER_PROTOCOL_VERSION }),
    });
    expect(response.ok).toBe(true);
    const reservation: SeatReservation = await response.json();
    const room = matchMaker.getLocalRoomById(reservation.roomId);
    if (!(room instanceof ReactorRescueRoom)) throw new Error('Expected a lobby from matchmaking');
    expect(room.state.crew.size).toBe(0);
    const lookup = () => fetch(`${harness.origin}/room-code?code=${room.state.roomCode}`);

    now = LOBBY_EXPIRATION_MS - 1;
    expect((await lookup()).status).toBe(200);
    now++;
    await vi.waitFor(() => expect(matchMaker.getLocalRoomById(room.roomId)).toBeUndefined());
    const expired = await lookup();
    expect(expired.status).toBe(404);
    await expect(expired.json()).resolves.toEqual({ error: 'expired-room-code' });
  } finally {
    clock.mockRestore();
    await harness.close();
  }
});
