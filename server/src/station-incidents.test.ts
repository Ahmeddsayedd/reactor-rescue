import { expect, it } from 'vitest';
import { advanceReactorTick, initializeReactorSimulation } from './reactor-simulation.ts';

const expectedIncidents = [
  { kind: 'cooling-malfunction', start: 40, end: 50, temperature: 42, energy: 69, integrity: 90 },
  { kind: 'power-fluctuation', start: 90, end: 102, temperature: 41, energy: 67, integrity: 90 },
  { kind: 'structural-instability', start: 140, end: 155, temperature: 42, energy: 68, integrity: 89 },
] as const;

it('applies exactly one scheduled modifier on each active tick and ordinary drift everywhere else', () => {
  const simulation = initializeReactorSimulation();
  const affectedTicks: Record<string, number[]> = {};
  expect(simulation.activeIncident).toBeUndefined();
  for (let tick = 1; tick <= 180; tick++) {
    Object.assign(simulation.readings, { temperature: 40, energy: 70, integrity: 90 });
    advanceReactorTick(simulation);
    const expected = expectedIncidents.find(({ start, end }) => start <= tick && tick < end);
    expect(simulation.readings, `readings at tick ${tick}`).toMatchObject({
      elapsedTicks: tick, temperature: expected?.temperature ?? 41,
      energy: expected?.energy ?? 69, integrity: expected?.integrity ?? 90,
    });
    expect(simulation.activeIncident?.kind, `incident at tick ${tick}`).toBe(expected?.kind);
    expect(simulation.activeIncident?.expirationTick).toBe(expected?.end);
    if (simulation.activeIncident) {
      (affectedTicks[simulation.activeIncident.kind] ??= []).push(tick);
    }
  }
  expect(Object.values(affectedTicks).map((ticks) => ticks.length)).toEqual([10, 12, 15]);
});

it('uses incident-adjusted heat and energy for threshold damage and clamps all resources', () => {
  const simulation = initializeReactorSimulation();
  Object.assign(simulation.readings, { elapsedTicks: 139, temperature: 78, energy: 2, integrity: 10 });
  advanceReactorTick(simulation);
  expect(simulation.readings).toMatchObject({ temperature: 80, energy: 0, integrity: 6 });
  expect(simulation.criticalExposureTicks).toBe(1);
  Object.assign(simulation.readings, { temperature: 99, integrity: 2 });
  advanceReactorTick(simulation);
  expect(simulation.readings).toMatchObject({ temperature: 100, energy: 0, integrity: 0 });
  expect(simulation.criticalExposureTicks).toBe(2);
});

it('repeats identical progression and initializes independent round and incident state', () => {
  const first = initializeReactorSimulation();
  const second = initializeReactorSimulation();
  for (let tick = 1; tick <= 154; tick++) {
    advanceReactorTick(first);
    advanceReactorTick(second);
    expect(first).toEqual(second);
  }
  expect(first.activeIncident?.kind).toBe('structural-instability');
  const fresh = initializeReactorSimulation();
  expect(fresh.readings.elapsedTicks).toBe(0);
  expect(fresh.activeIncident).toBeUndefined();
  advanceReactorTick(fresh);
  expect(fresh.activeIncident).toBeUndefined();
  expect(first.activeIncident?.kind).toBe('structural-instability');
});
