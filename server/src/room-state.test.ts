import { once } from 'node:events';
import { Room } from '@colyseus/core';
import { Client } from '@colyseus/sdk';
import { expect, it, vi } from 'vitest';
import { createMultiplayerServer } from './http.ts';
import { CrewSeatState, SynchronizedRoomState } from './room-state.ts';

it('gives each room its own roster and reactor state', () => {
  const first = new SynchronizedRoomState();
  const second = new SynchronizedRoomState();
  first.crew.set('seat-1', new CrewSeatState());
  first.energy = 20;

  expect(second.crew.size).toBe(0);
  expect(second.energy).toBe(70);
});

it('synchronizes identical initial state and server patches to two real clients', async () => {
  const { httpServer, gameServer, listen } = createMultiplayerServer(false);
  const state = new SynchronizedRoomState();
  const engineer = new CrewSeatState({
    displayName: 'Riley',
    role: 'engineer',
    connected: true,
  });
  state.crew.set('seat-1', engineer);
  gameServer.define('state-sync-test', class extends Room<{ state: SynchronizedRoomState }> {
    onCreate() {
      this.setState(state);
    }
  });

  try {
    await listen(0, '127.0.0.1');
    const address = httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
    const origin = `http://127.0.0.1:${address.port}`;

    const first = await new Client(origin).create<SynchronizedRoomState>('state-sync-test');
    try {
      const second = await new Client(origin).joinById<SynchronizedRoomState>(first.roomId);
      try {
        expect(first.sessionId).not.toBe(second.sessionId);
        const initial = {
          crew: { 'seat-1': { displayName: 'Riley', role: 'engineer', ready: false, connected: true, isBot: false } },
          phase: 'lobby', temperature: 40, energy: 70, integrity: 90, elapsedTicks: 0, durationTicks: 180,
        };
        await vi.waitFor(() => {
          expect(first.state?.toJSON()).toEqual(initial);
          expect(second.state?.toJSON()).toEqual(initial);
        });

        engineer.ready = true;
        engineer.connected = false;
        state.crew.set('seat-2', new CrewSeatState({ displayName: 'Bot', role: 'operator', isBot: true }));
        state.phase = 'active';
        state.roundId = 'round-1';
        state.temperature = 74;
        state.energy = 63;
        state.integrity = 82;
        state.elapsedTicks = 7;
        const updated = {
          ...initial,
          crew: {
            'seat-1': { ...initial.crew['seat-1'], ready: true, connected: false },
            'seat-2': { displayName: 'Bot', role: 'operator', ready: false, connected: false, isBot: true },
          },
          phase: 'active', roundId: 'round-1', temperature: 74, energy: 63, integrity: 82, elapsedTicks: 7,
        };
        await vi.waitFor(() => {
          expect(first.state.toJSON()).toEqual(updated);
          expect(second.state.toJSON()).toEqual(updated);
        });

        const publicState = JSON.stringify(first.state.toJSON());
        for (const client of [first, second]) {
          expect(client.reconnectionToken).not.toBe('');
          expect(publicState).not.toContain(client.sessionId);
          expect(publicState).not.toContain(client.reconnectionToken);
        }

        first.state.temperature = 99;
        expect(state.temperature).toBe(74);
        expect(second.state.temperature).toBe(74);
        state.temperature = 60;
        await vi.waitFor(() => {
          expect(first.state.temperature).toBe(60);
          expect(second.state.temperature).toBe(60);
        });

        const health = await fetch(`${origin}/health`);
        expect(health.status).toBe(200);
        await expect(health.json()).resolves.toEqual({ status: 'ok' });
      } finally {
        await second.leave();
      }
    } finally {
      await first.leave();
    }
  } finally {
    const closed = httpServer.listening ? once(httpServer, 'close') : undefined;
    await gameServer.gracefullyShutdown(false);
    await closed;
  }
});
