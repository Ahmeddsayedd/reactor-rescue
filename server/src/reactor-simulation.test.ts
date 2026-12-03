import { expect, it } from 'vitest';
import { advanceReactorHeat, initializeReactorSimulation } from './reactor-simulation.ts';

it('initializes documented readings and independent round data on every call', () => {
  const first = initializeReactorSimulation();
  const second = initializeReactorSimulation();
  expect(first).toEqual({
    readings: { temperature: 40, energy: 70, integrity: 90, elapsedTicks: 0, durationTicks: 180 },
    criticalExposureTicks: 0,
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

it('counts critical exposure from post-drift temperature and resets it on recovery', () => {
  const simulation = initializeReactorSimulation();
  const duplicate = initializeReactorSimulation();
  for (let tick = 1; tick <= 39; tick++) {
    advanceReactorHeat(simulation);
    advanceReactorHeat(duplicate);
    expect(simulation.readings.temperature).toBe(40 + tick);
    expect(simulation.criticalExposureTicks).toBe(0);
  }
  advanceReactorHeat(simulation);
  advanceReactorHeat(duplicate);
  expect(simulation).toEqual(duplicate);
  expect(simulation.readings.temperature).toBe(80);
  expect(simulation.criticalExposureTicks).toBe(1);

  simulation.readings.temperature = 79;
  advanceReactorHeat(simulation);
  expect(simulation.criticalExposureTicks).toBe(2);
  simulation.readings.temperature = 78;
  advanceReactorHeat(simulation);
  expect(simulation.readings.temperature).toBe(79);
  expect(simulation.criticalExposureTicks).toBe(0);
  advanceReactorHeat(simulation);
  expect(simulation.criticalExposureTicks).toBe(1);
  expect(duplicate.readings.temperature).toBe(80);
});

it('clamps temperature to the documented bounds without changing other resources', () => {
  const simulation = initializeReactorSimulation();
  simulation.readings.temperature = -2;
  advanceReactorHeat(simulation);
  expect(simulation.readings.temperature).toBe(0);
  simulation.readings.temperature = 99;
  advanceReactorHeat(simulation);
  expect(simulation.readings.temperature).toBe(100);
  advanceReactorHeat(simulation);
  expect(simulation.readings).toMatchObject({ temperature: 100, energy: 70, integrity: 90 });
  expect(simulation.criticalExposureTicks).toBe(2);
});
