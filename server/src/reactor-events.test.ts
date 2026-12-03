import { expect, it } from 'vitest';
import { recordReactorEvent, recordReactorTransitions } from './reactor-events.ts';
import { initializeReactorSimulation } from './reactor-simulation.ts';
import { CooperationRequestState, SynchronizedRoomState } from './room-state.ts';

it('retains the newest 32 public events and preserves sequence numbers after eviction', () => {
  const state = new SynchronizedRoomState();
  for (let tick = 0; tick < 40; tick++) {
    recordReactorEvent(state, tick, { kind: 'critical-exposure-started' });
  }
  const events = state.toJSON().reactorEvents;
  expect(events).toHaveLength(32);
  expect(events[0]).toEqual({ kind: 'critical-exposure-started', sequence: 9, tick: 8 });
  expect(events.at(-1)).toEqual({ kind: 'critical-exposure-started', sequence: 40, tick: 39 });
  expect(new SynchronizedRoomState().reactorEvents).toHaveLength(0);
});

it('records request expiry without repeating unchanged exposure or completion', () => {
  const state = new SynchronizedRoomState({ criticalExposureTicks: 1, cooperationComplete: true });
  const simulation = initializeReactorSimulation();
  simulation.criticalExposureTicks = 2;
  simulation.cooperation.complete = true;
  recordReactorTransitions(state, simulation);
  expect(state.reactorEvents).toHaveLength(0);
  state.emergencyShutdownRequest = new CooperationRequestState({
    id: 'public-shutdown', requestingSeatId: 'public-seat', lastEligibleTick: 46,
  });
  simulation.readings.elapsedTicks = 47;
  recordReactorTransitions(state, simulation);
  expect(state.toJSON().reactorEvents).toEqual([{
    kind: 'request-expired', requestType: 'emergency-shutdown', cooperationRequestId: 'public-shutdown',
    requestingSeatId: 'public-seat', sequence: 1, tick: 47, lastEligibleTick: 46,
  }]);
});
