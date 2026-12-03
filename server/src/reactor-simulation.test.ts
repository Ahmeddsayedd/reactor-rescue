import { expect, it } from 'vitest';
import {
  advanceReactorHeat, applyReactorDamage, confirmCoordinatedRepair, consumeReactorEnergy, coolReactor,
  expireCooperationRequests, initializeReactorSimulation, repairReactor, requestCoordinatedRepair,
  routeReactorPower, trySpendReactorEnergy,
} from './reactor-simulation.ts';

it.each([['engineer', 8, 40, 56], ['commander', 10, 100, 100]] as const)(
  'allows a distinct seat to confirm a %s request at its inclusive %i-tick boundary',
  (role, window, integrity, finalIntegrity) => {
    const simulation = initializeReactorSimulation();
    Object.assign(simulation.readings, { elapsedTicks: 20, energy: 8, integrity });
    expect(requestCoordinatedRepair(simulation, 'origin', role, 'request')).toBeUndefined();
    expect(simulation.cooperation.request).toEqual({ id: 'request', requestingSeatId: 'origin', lastEligibleTick: 20 + window });
    expect(simulation.cooldownsBySeat.get('origin')?.get('request-coordinated-repair')).toBe(26);
    expect(simulation.readings.energy).toBe(8);
    simulation.readings.elapsedTicks += window;
    expireCooperationRequests(simulation);
    expect(confirmCoordinatedRepair(simulation, 'other', 'request')).toBeUndefined();
    expect(simulation.readings).toMatchObject({ integrity: finalIntegrity, energy: 0 });
    expect(simulation.cooperation).toEqual({ request: null, complete: true });
  },
);

it('preserves pending cooperation on rejected confirmations and cannot confirm expired or superseded IDs', () => {
  const simulation = initializeReactorSimulation();
  simulation.readings.energy = 7;
  expect(requestCoordinatedRepair(simulation, 'origin', 'technician', 'first')).toBeUndefined();
  const before = structuredClone(simulation);
  expect(confirmCoordinatedRepair(simulation, 'origin', 'first')).toBe('same-seat');
  expect(confirmCoordinatedRepair(simulation, 'other', 'wrong')).toBe('repair-request-not-active');
  expect(confirmCoordinatedRepair(simulation, 'other', 'first')).toBe('insufficient-energy');
  expect(simulation).toEqual(before);

  simulation.readings.elapsedTicks = 9;
  simulation.readings.energy = 8;
  const expired = structuredClone(simulation);
  expect(confirmCoordinatedRepair(simulation, 'other', 'first')).toBe('repair-request-not-active');
  expect(simulation).toEqual(expired);
  expireCooperationRequests(simulation);
  expect(simulation.cooperation).toEqual({ request: null, complete: false });
  expect(requestCoordinatedRepair(simulation, 'origin', 'technician', 'second')).toBeUndefined();
  const reopened = structuredClone(simulation);
  expect(confirmCoordinatedRepair(simulation, 'other', 'first')).toBe('repair-request-not-active');
  expect(simulation).toEqual(reopened);
});

it.each([
  ['engineer', 40, 50],
  ['operator', 40, 50],
  ['commander', 40, 50],
  ['technician', 40, 54],
  ['technician', 95, 100],
  ['engineer', 100, 100],
] as const)('repairs as %s from %i integrity using the last eight energy', (role, integrity, nextIntegrity) => {
  const simulation = initializeReactorSimulation();
  Object.assign(simulation.readings, { energy: 8, integrity });
  expect(repairReactor(simulation, 'seat', role)).toBeUndefined();
  expect(simulation.readings).toMatchObject({ integrity: nextIntegrity, energy: 0, temperature: 40 });
  expect(simulation.cooldownsBySeat.get('seat')?.get('repair')).toBe(5);
});

it('preserves the simulation when the reserve cannot fund a repair', () => {
  const simulation = initializeReactorSimulation();
  simulation.readings.energy = 7;
  const before = structuredClone(simulation);
  expect(repairReactor(simulation, 'seat', 'technician')).toBe('insufficient-energy');
  expect(simulation).toEqual(before);
});

it('preserves the simulation during repair cooldown and accepts again exactly five ticks later', () => {
  const simulation = initializeReactorSimulation();
  Object.assign(simulation.readings, { integrity: 40, elapsedTicks: 10 });
  expect(repairReactor(simulation, 'seat', 'engineer')).toBeUndefined();
  simulation.readings.elapsedTicks = 14;
  const before = structuredClone(simulation);
  expect(repairReactor(simulation, 'seat', 'engineer')).toBe('on-cooldown');
  expect(simulation).toEqual(before);
  simulation.readings.elapsedTicks = 15;
  expect(repairReactor(simulation, 'seat', 'engineer')).toBeUndefined();
  expect(simulation.readings).toMatchObject({ integrity: 60, energy: 54 });
  expect(simulation.cooldownsBySeat.get('seat')?.get('repair')).toBe(20);
});

it.each([
  ['technician', 0, 0, 18, 1],
  ['operator', 70, 40, 90, 41],
  ['engineer', 95, 99, 100, 100],
  ['operator', 100, 40, 100, 41],
  ['operator', 100, 100, 100, 100],
] as const)('routes power as %s from %i energy and %i heat', (role, energy, temperature, nextEnergy, nextHeat) => {
  const simulation = initializeReactorSimulation();
  Object.assign(simulation.readings, { energy, temperature });
  expect(routeReactorPower(simulation, 'seat', role)).toBeUndefined();
  expect(simulation.readings).toMatchObject({ energy: nextEnergy, temperature: nextHeat, integrity: 90 });
  expect(simulation.cooldownsBySeat.get('seat')?.get('route-power')).toBe(6);
});

it('preserves simulation during route cooldown and accepts again exactly six ticks later', () => {
  const simulation = initializeReactorSimulation();
  simulation.readings.elapsedTicks = 10;
  expect(routeReactorPower(simulation, 'seat', 'technician')).toBeUndefined();
  simulation.readings.elapsedTicks = 15;
  const before = structuredClone(simulation);
  expect(routeReactorPower(simulation, 'seat', 'technician')).toBe('on-cooldown');
  expect(simulation).toEqual(before);
  simulation.readings.elapsedTicks = 16;
  expect(routeReactorPower(simulation, 'seat', 'technician')).toBeUndefined();
  expect(simulation.readings).toMatchObject({ energy: 100, temperature: 42 });
  expect(simulation.cooldownsBySeat.get('seat')?.get('route-power')).toBe(22);
});

it.each([0, 5])('spends the last six energy when cooling from temperature %i', (temperature) => {
  const simulation = initializeReactorSimulation();
  Object.assign(simulation.readings, { temperature, energy: 6 });
  expect(coolReactor(simulation, 'seat', 'operator')).toBeUndefined();
  expect(simulation.readings).toMatchObject({ temperature: 0, energy: 0, integrity: 90 });
});

it('preserves the full simulation when energy is one short of the cooling cost', () => {
  const simulation = initializeReactorSimulation();
  simulation.readings.energy = 5;
  const before = structuredClone(simulation);
  expect(coolReactor(simulation, 'seat', 'engineer')).toBe('insufficient-energy');
  expect(simulation).toEqual(before);
});

it('allows the same seat to cool again exactly four ticks after acceptance', () => {
  const simulation = initializeReactorSimulation();
  Object.assign(simulation.readings, { temperature: 100, energy: 100, elapsedTicks: 10 });
  expect(coolReactor(simulation, 'seat', 'engineer')).toBeUndefined();
  expect(simulation.readings).toMatchObject({ temperature: 88, energy: 94 });
  simulation.readings.elapsedTicks = 13;
  const before = structuredClone(simulation);
  expect(coolReactor(simulation, 'seat', 'engineer')).toBe('on-cooldown');
  expect(simulation).toEqual(before);
  simulation.readings.elapsedTicks = 14;
  expect(coolReactor(simulation, 'seat', 'engineer')).toBeUndefined();
  expect(simulation.readings).toMatchObject({ temperature: 76, energy: 88 });
  expect(simulation.cooldownsBySeat.get('seat')?.get('cool')).toBe(18);
});

it.each([
  [79, 1, 90],
  [80, 1, 88],
  [79, 0, 89],
  [80, 0, 87],
])('at temperature %i and energy %i leaves integrity at %i', (temperature, energy, integrity) => {
  const simulation = initializeReactorSimulation();
  Object.assign(simulation.readings, { temperature, energy });
  expect(applyReactorDamage(simulation)).toBe(false);
  expect(simulation.readings).toMatchObject({ temperature, energy, integrity });
});

it('clamps both integrity bounds and reports zero on and after depletion', () => {
  const simulation = initializeReactorSimulation();
  simulation.readings.integrity = 101;
  expect(applyReactorDamage(simulation)).toBe(false);
  expect(simulation.readings.integrity).toBe(100);

  Object.assign(simulation.readings, { temperature: 80, energy: 0, integrity: 4 });
  expect(applyReactorDamage(simulation)).toBe(false);
  expect(simulation.readings.integrity).toBe(1);
  expect(applyReactorDamage(simulation)).toBe(true);
  expect(simulation.readings.integrity).toBe(0);
  expect(applyReactorDamage(simulation)).toBe(true);
  expect(simulation.readings.integrity).toBe(0);
});

it('consumes one unit per tick deterministically and holds empty reserves at zero', () => {
  const first = initializeReactorSimulation();
  const second = initializeReactorSimulation();
  for (let tick = 1; tick <= 71; tick++) {
    consumeReactorEnergy(first);
    consumeReactorEnergy(second);
    expect(first.readings.energy).toBe(Math.max(0, 70 - tick));
  }
  expect(first).toEqual(second);
  first.readings.energy = 102;
  consumeReactorEnergy(first);
  expect(first.readings.energy).toBe(100);
  consumeReactorEnergy(first);
  expect(first.readings).toMatchObject({ energy: 99, temperature: 40, integrity: 90 });
});

it('charges the full cost only when the reserve covers a valid expenditure', () => {
  const simulation = initializeReactorSimulation();
  for (const cost of [71, -1, 0.5, Infinity, NaN]) {
    expect(trySpendReactorEnergy(simulation, cost)).toBe(false);
    expect(simulation).toEqual(initializeReactorSimulation());
  }
  expect(trySpendReactorEnergy(simulation, 6)).toBe(true);
  expect(simulation.readings.energy).toBe(64);
  expect(trySpendReactorEnergy(simulation, 64)).toBe(true);
  expect(trySpendReactorEnergy(simulation, 0)).toBe(true);
  expect(trySpendReactorEnergy(simulation, 1)).toBe(false);
  expect(simulation.readings.energy).toBe(0);
});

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
    shutdown: { used: false, request: null },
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
