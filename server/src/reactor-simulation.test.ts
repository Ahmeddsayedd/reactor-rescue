import { expect, it } from 'vitest';
import { initializeReactorSimulation } from './reactor-simulation.ts';

it('initializes documented readings and independent round data on every call', () => {
  const first = initializeReactorSimulation();
  const second = initializeReactorSimulation();
  expect(first).toEqual({
    readings: { temperature: 40, energy: 70, integrity: 90, elapsedTicks: 0, durationTicks: 180 },
    queuedActions: [],
    cooldownsBySeat: new Map(),
    acknowledgementsBySeat: new Map(),
    cooperation: { complete: false, request: null },
  });
  expect(second).toEqual(first);

  first.readings.temperature = 95;
  first.readings.elapsedTicks = 42;
  first.queuedActions.push({
    seatId: 'seat',
    action: { scope: 'round', roundId: 'round', requestId: 'request', intent: { kind: 'cool' } },
  });
  first.cooldownsBySeat.set('seat', new Map([['cool', 46]]));
  first.acknowledgementsBySeat.set('seat', new Map());
  first.cooperation.complete = true;
  first.cooperation.request = { id: 'repair', requestingSeatId: 'seat', lastEligibleTick: 50 };

  expect(second).toEqual(initializeReactorSimulation());
  expect(second.readings.temperature).toBe(40);
  expect(second.queuedActions).toHaveLength(0);
  expect(second.cooldownsBySeat.size).toBe(0);
  expect(second.acknowledgementsBySeat.size).toBe(0);
  expect(second.cooperation).toEqual({ complete: false, request: null });
});
