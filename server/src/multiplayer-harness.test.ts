import { Room } from '@colyseus/core';
import { expect, it } from 'vitest';
import { startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { SynchronizedRoomState } from './room-state.ts';

it('isolates rooms and disposes connected clients, rooms, and timers', async () => {
  const serverRooms = new Map<string, TestRoom>();
  const disposed: string[] = [];
  class TestRoom extends Room<{ state: SynchronizedRoomState }> {
    onCreate() {
      this.setState(new SynchronizedRoomState());
      this.clock.setInterval(() => {}, 1_000);
      serverRooms.set(this.roomId, this);
    }

    onDispose() {
      disposed.push(this.roomId);
    }
  }

  const harness = await startMultiplayerHarness({ isolated: TestRoom });
  try {
    await expect(startMultiplayerHarness({})).rejects.toThrow('Close the active multiplayer harness');
    const first = await harness.createRoom<SynchronizedRoomState>('isolated');
    const peer = await harness.joinRoom<SynchronizedRoomState>(first.roomId);
    const other = await harness.createRoom<SynchronizedRoomState>('isolated');
    expect(peer.sessionId).not.toBe(first.sessionId);
    expect(other.roomId).not.toBe(first.roomId);
    await Promise.all([first, peer, other].map((room) => waitForRoomState(room, (state) => state.energy === 70)));

    const serverRoom = serverRooms.get(first.roomId);
    if (!serverRoom) throw new Error('Missing server-side room');
    serverRoom.state.energy = 20;
    await Promise.all([first, peer].map((room) => waitForRoomState(room, (state) => state.energy === 20)));
    expect(other.state.energy).toBe(70);
    await expect(waitForRoomState(other, (state) => state.energy === 0, 20))
      .rejects.toThrow('Room state condition was not met');

    const interrupted = expect(waitForRoomState(other, (state) => state.energy === 0))
      .rejects.toThrow('Room connection closed');
    await harness.close();
    await interrupted;
    expect([first, peer, other].every((room) => !room.connection.isOpen)).toBe(true);
    expect(disposed).toHaveLength(2);
    for (const room of serverRooms.values()) {
      expect(room.clock.running).toBe(false);
      expect(room.clock.delayed).toHaveLength(0);
    }
    await expect(fetch(`${harness.origin}/health`)).rejects.toThrow();
  } finally {
    await harness.close();
  }
});

it('starts a fresh server with no registrations or room IDs from its predecessor', async () => {
  const first = await startMultiplayerHarness({ previous: class extends Room {} });
  let previousId: string;
  try {
    previousId = (await first.createRoom('previous')).roomId;
  } finally {
    await first.close();
  }

  const second = await startMultiplayerHarness({ current: class extends Room {} });
  try {
    await expect(second.joinRoom(previousId)).rejects.toThrow();
    await expect(second.createRoom('previous')).rejects.toThrow();
    const current = await second.createRoom('current');
    expect(current.connection.isOpen).toBe(true);
    expect(current.roomId).not.toBe(previousId);
  } finally {
    await second.close();
  }
});
