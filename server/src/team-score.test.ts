import { expect, it } from 'vitest';
import type { RoundSummary } from '../../shared/src/multiplayer.ts';
import { calculateTeamScore } from './team-score.ts';

const victory: RoundSummary['outcome'] = { result: 'victory', reason: 'stabilized' };
const defeat: RoundSummary['outcome'] = { result: 'defeat', reason: 'meltdown' };

it('scores the same terminal performance deterministically and awards the authoritative victory bonus', () => {
  const result = Object.freeze({
    outcome: victory,
    elapsedTicks: 180,
    finalResources: Object.freeze({ temperature: 47, energy: 59, integrity: 85 }),
    cooperationComplete: true,
  });
  expect(calculateTeamScore(result)).toBe(882);
  expect(calculateTeamScore(structuredClone(result))).toBe(882);
  expect(calculateTeamScore({ ...result, outcome: defeat })).toBe(682);
  expect(calculateTeamScore({ ...result, outcome: defeat, cooperationComplete: false })).toBe(582);
});

it('rounds survival points down and scores an early defeat without cooperation', () => {
  expect(calculateTeamScore({
    outcome: defeat,
    elapsedTicks: 50,
    finalResources: { temperature: 100, energy: 20, integrity: 68 },
    cooperationComplete: false,
  })).toBe(239);
});

it.each([
  [180, 0, 100, 100, victory, true, 1000],
  [240, -1, 150, 101, victory, true, 1000],
  [-10, 112, -5, -12, defeat, false, 0],
  [0, 100, 0, 0, defeat, false, 0],
  [0, 25.5, 37.5, 50.25, defeat, false, 212],
] as const)('scores bounded terminal readings with elapsed ticks %s and heat %s',
  (elapsedTicks, temperature, energy, integrity, outcome, cooperationComplete, expected) => {
    expect(calculateTeamScore({
      outcome, elapsedTicks, finalResources: { temperature, energy, integrity }, cooperationComplete,
    })).toBe(expected);
  });
