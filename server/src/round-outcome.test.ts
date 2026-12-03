import { expect, it } from 'vitest';
import { advanceReactorTick, evaluateRoundOutcome, initializeReactorSimulation } from './reactor-simulation.ts';

it('keeps a round active through sustained critical exposure and empty energy until a hard loss', () => {
  const simulation = initializeReactorSimulation();
  for (let tick = 0; tick < 30; tick++) {
    // Hold heat below meltdown to isolate the exposure counter from the hard heat limit.
    simulation.readings.temperature = 80;
    advanceReactorTick(simulation);
    expect(evaluateRoundOutcome(simulation)).toBeUndefined();
  }
  expect(simulation.criticalExposureTicks).toBe(30);
  expect(simulation.readings.integrity).toBe(30);
  simulation.readings.energy = 0;
  advanceReactorTick(simulation);
  expect(simulation.readings.integrity).toBe(27);
  expect(evaluateRoundOutcome(simulation)).toBeUndefined();
  simulation.readings.integrity = 3;
  advanceReactorTick(simulation);
  expect(evaluateRoundOutcome(simulation)).toEqual({ result: 'defeat', reason: 'system-failure' });
});

it.each([20, 180])('prioritizes meltdown over system failure at tick %i', (elapsedTicks) => {
  const simulation = initializeReactorSimulation();
  Object.assign(simulation.readings, { temperature: 100, integrity: 0, energy: 0, elapsedTicks });
  expect(evaluateRoundOutcome(simulation)).toEqual({ result: 'defeat', reason: 'meltdown' });
  simulation.readings.temperature = 99;
  expect(evaluateRoundOutcome(simulation)).toEqual({ result: 'defeat', reason: 'system-failure' });
});

it('waits for tick 180 and accepts the exact stable bounds only with coordinated repair', () => {
  const simulation = initializeReactorSimulation();
  Object.assign(simulation.readings, { elapsedTicks: 179, temperature: 64, energy: 21, integrity: 60 });
  simulation.shutdown.used = true;
  expect(evaluateRoundOutcome(simulation)).toBeUndefined();
  advanceReactorTick(simulation);
  expect(simulation.readings).toMatchObject({ elapsedTicks: 180, temperature: 65, energy: 20, integrity: 60 });
  expect(evaluateRoundOutcome(simulation)).toEqual({ result: 'defeat', reason: 'cooperation-incomplete' });
  simulation.cooperation.complete = true;
  expect(evaluateRoundOutcome(simulation)).toEqual({ result: 'victory', reason: 'stabilized' });
});

it.each([
  { temperature: 66, energy: 20, integrity: 60 },
  { temperature: 65, energy: 19, integrity: 60 },
  { temperature: 65, energy: 20, integrity: 59 },
])('prioritizes unstable resources over missing cooperation at the deadline (%o)', (readings) => {
  const simulation = initializeReactorSimulation();
  Object.assign(simulation.readings, readings, { elapsedTicks: 179 });
  expect(evaluateRoundOutcome(simulation)).toBeUndefined();
  simulation.readings.elapsedTicks = 180;
  expect(evaluateRoundOutcome(simulation)).toEqual({ result: 'defeat', reason: 'unstable-reactor' });
  simulation.cooperation.complete = true;
  expect(evaluateRoundOutcome(simulation)).toEqual({ result: 'defeat', reason: 'unstable-reactor' });
});
