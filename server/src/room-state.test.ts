import { Room } from '@colyseus/core';
import { expect, it } from 'vitest';
import { startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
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
  const state = new SynchronizedRoomState();
  const engineer = new CrewSeatState({
    displayName: 'Riley',
    role: 'engineer',
    connected: true,
  });
  state.crew.set('seat-1', engineer);
  const harness = await startMultiplayerHarness({
    'state-sync-test': class extends Room<{ state: SynchronizedRoomState }> {
      onCreate() {
        this.setState(state);
      }
    },
  });

  try {
    const first = await harness.createRoom<SynchronizedRoomState>('state-sync-test');
    const second = await harness.joinRoom<SynchronizedRoomState>(first.roomId);
    const clients = [first, second];
    expect(first.sessionId).not.toBe(second.sessionId);
    const initial = {
      crew: { 'seat-1': { displayName: 'Riley', role: 'engineer', ready: false, connected: true, isBot: false, actionEligibleTicks: {} } },
      phase: 'lobby', temperature: 40, energy: 70, integrity: 90, elapsedTicks: 0, durationTicks: 180,
      crewSize: 4,
      lobbyReady: false,
      cooperationComplete: false,
      emergencyShutdownUsed: false,
      criticalExposureTicks: 0,
      reactorEvents: [],
    };
    const initialStates = await Promise.all(clients.map(
      (client) => waitForRoomState(client, (snapshot) => snapshot.crew?.has('seat-1')),
    ));
    expect(initialStates.map((snapshot) => snapshot.toJSON())).toEqual([initial, initial]);

    engineer.ready = true;
    engineer.connected = false;
    engineer.actionEligibleTicks.set('cool', 9);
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
        'seat-1': { ...initial.crew['seat-1'], ready: true, connected: false, actionEligibleTicks: { cool: 9 } },
        'seat-2': { displayName: 'Bot', role: 'operator', ready: false, connected: false, isBot: true, actionEligibleTicks: {} },
      },
      phase: 'active', roundId: 'round-1', temperature: 74, energy: 63, integrity: 82, elapsedTicks: 7,
    };
    const updatedStates = await Promise.all(clients.map(
      (client) => waitForRoomState(client, (snapshot) => snapshot.elapsedTicks === 7),
    ));
    expect(updatedStates.map((snapshot) => snapshot.toJSON())).toEqual([updated, updated]);

    const publicState = JSON.stringify(first.state.toJSON());
    for (const client of clients) {
      expect(client.reconnectionToken).not.toBe('');
      expect(publicState).not.toContain(client.sessionId);
      expect(publicState).not.toContain(client.reconnectionToken);
    }

    first.state.temperature = 99;
    expect(state.temperature).toBe(74);
    expect(second.state.temperature).toBe(74);
    state.temperature = 60;
    await Promise.all(clients.map(
      (client) => waitForRoomState(client, (snapshot) => snapshot.temperature === 60),
    ));

    const health = await fetch(`${harness.origin}/health`);
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toEqual({ status: 'ok' });
  } finally {
    await harness.close();
  }
});
