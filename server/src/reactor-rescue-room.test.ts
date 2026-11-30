import { matchMaker } from '@colyseus/core';
import { expect, it, vi } from 'vitest';
import { startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { REACTOR_RESCUE_ROOM, ReactorRescueRoom } from './reactor-rescue-room.ts';
import type { SynchronizedRoomState } from './room-state.ts';

it('creates production rooms with independent authoritative state', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const first = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const peer = await harness.joinRoom<SynchronizedRoomState>(first.roomId);
    const other = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    expect(peer.sessionId).not.toBe(first.sessionId);
    expect(other.roomId).not.toBe(first.roomId);

    for (const room of [first, peer, other]) {
      const state = await waitForRoomState(room, (snapshot) => snapshot.phase === 'lobby');
      expect(state).toMatchObject({ temperature: 40, energy: 70, integrity: 90, elapsedTicks: 0, durationTicks: 180 });
      expect(state.crew.size).toBe(0);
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
