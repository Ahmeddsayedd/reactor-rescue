import { matchMaker } from '@colyseus/core';
import { expect, it, vi } from 'vitest';
import { startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { REACTOR_RESCUE_ROOM } from '../../shared/src/multiplayer.ts';
import { normalizeRoomCode } from '../../shared/src/room-code.ts';
import { ReactorRescueRoom } from './reactor-rescue-room.ts';
import type { SynchronizedRoomState } from './room-state.ts';

it('lets separate clients join by a normalized code and expires it on disposal', async () => {
  const harness = await startMultiplayerHarness({});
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
    await vi.waitFor(async () => {
      const expired = await lookup(roomCode);
      expect(expired.status).toBe(404);
      await expect(expired.json()).resolves.toEqual({ error: 'expired-room-code' });
    });
    const remaining = await lookup(otherState.roomCode ?? '');
    expect(remaining.status).toBe(200);
    await expect(remaining.json()).resolves.toEqual({ roomId: other.roomId });
  } finally {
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
    await vi.waitFor(() => {
      expect(matchMaker.getLocalRoomById(first.roomId)).toBeUndefined();
      expect(room.clock.running).toBe(false);
      expect(room.clock.delayed).toHaveLength(0);
    });
    await expect(harness.joinRoom(first.roomId)).rejects.toThrow();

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
    await harness.close();
  }
});
