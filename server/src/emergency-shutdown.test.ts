import { expect, it } from 'vitest';
import {
  armEmergencyShutdown, confirmEmergencyShutdown, expireCooperationRequests, initializeReactorSimulation,
} from './reactor-simulation.ts';

it.each([['operator', 6], ['commander', 9]] as const)(
  'allows %s to arm at exactly 80 and a second seat to confirm at the inclusive %i-tick deadline',
  (role, window) => {
    const simulation = initializeReactorSimulation();
    Object.assign(simulation.readings, { temperature: 80, energy: 12, elapsedTicks: 40 });
    expect(armEmergencyShutdown(simulation, 'origin', role, 'request')).toBeUndefined();
    expect(simulation.shutdown.request).toEqual({ id: 'request', requestingSeatId: 'origin', lastEligibleTick: 40 + window });
    expect(simulation.readings.energy).toBe(12);
    expect(simulation.cooldownsBySeat.get('origin')?.get('arm-emergency-shutdown')).toBe(50);
    simulation.readings.elapsedTicks += window;
    expireCooperationRequests(simulation);
    expect(confirmEmergencyShutdown(simulation, 'other', 'request')).toBeUndefined();
    expect(simulation.readings).toMatchObject({ temperature: 50, energy: 0, integrity: 90 });
    expect(simulation.shutdown).toEqual({ request: null, used: true });
    expect(simulation.cooperation).toEqual({ request: null, complete: false });

    simulation.readings.temperature = 80;
    const after = structuredClone(simulation);
    expect(armEmergencyShutdown(simulation, 'third', 'engineer', 'second')).toBe('shutdown-already-used');
    expect(confirmEmergencyShutdown(simulation, 'third', 'request')).toBe('shutdown-already-used');
    expect(simulation).toEqual(after);

    const fresh = initializeReactorSimulation();
    expect(fresh.shutdown).toEqual({ request: null, used: false });
    expect(fresh.cooldownsBySeat.size).toBe(0);
    fresh.readings.temperature = 80;
    expect(armEmergencyShutdown(fresh, 'origin', role, 'fresh')).toBeUndefined();
  },
);

it('preserves shutdown state on insufficient heat, insufficient energy, stale IDs, and self-confirmation', () => {
  const simulation = initializeReactorSimulation();
  Object.assign(simulation.readings, { temperature: 79, energy: 11 });
  const beforeArm = structuredClone(simulation);
  expect(armEmergencyShutdown(simulation, 'origin', 'technician', 'request')).toBe('shutdown-temperature-too-low');
  expect(simulation).toEqual(beforeArm);

  simulation.readings.temperature = 80;
  expect(armEmergencyShutdown(simulation, 'origin', 'technician', 'request')).toBeUndefined();
  const armed = structuredClone(simulation);
  expect(armEmergencyShutdown(simulation, 'other', 'engineer', 'another')).toBe('shutdown-request-already-open');
  expect(confirmEmergencyShutdown(simulation, 'origin', 'request')).toBe('same-seat');
  expect(confirmEmergencyShutdown(simulation, 'other', 'stale')).toBe('shutdown-request-not-active');
  expect(confirmEmergencyShutdown(simulation, 'other', 'request')).toBe('insufficient-energy');
  expect(simulation).toEqual(armed);

  Object.assign(simulation.readings, { temperature: 79, energy: 12 });
  const cooled = structuredClone(simulation);
  expect(confirmEmergencyShutdown(simulation, 'other', 'request')).toBe('shutdown-temperature-too-low');
  expect(simulation).toEqual(cooled);
});

it('expires requests after the inclusive window and enforces the requesting seat cooldown independently', () => {
  const simulation = initializeReactorSimulation();
  Object.assign(simulation.readings, { temperature: 80, elapsedTicks: 40 });
  expect(armEmergencyShutdown(simulation, 'origin', 'engineer', 'expired')).toBeUndefined();
  simulation.readings.elapsedTicks = 47;
  const expired = structuredClone(simulation);
  expect(confirmEmergencyShutdown(simulation, 'other', 'expired')).toBe('shutdown-request-not-active');
  expect(simulation).toEqual(expired);
  expireCooperationRequests(simulation);
  expect(simulation.shutdown.request).toBeNull();

  simulation.readings.elapsedTicks = 49;
  const coolingDown = structuredClone(simulation);
  expect(armEmergencyShutdown(simulation, 'origin', 'engineer', 'early')).toBe('on-cooldown');
  expect(simulation).toEqual(coolingDown);
  simulation.readings.elapsedTicks = 50;
  expect(armEmergencyShutdown(simulation, 'origin', 'engineer', 'new')).toBeUndefined();
  expect(simulation.shutdown.request?.id).toBe('new');
  expect(confirmEmergencyShutdown(simulation, 'other', 'expired')).toBe('shutdown-request-not-active');
});
