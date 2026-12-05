import type { RoundSummary } from '../../shared/src/multiplayer.ts';
import { initialReactorReadings } from './reactor-simulation.ts';

export type RoundScoreInput = Pick<RoundSummary, 'outcome' | 'elapsedTicks' | 'finalResources' | 'cooperationComplete'>;

function clamp(value: number, maximum: number) {
  return Number.isNaN(value) ? 0 : Math.min(maximum, Math.max(0, value));
}

export function calculateTeamScoreBreakdown({ outcome, elapsedTicks, finalResources, cooperationComplete }: RoundScoreInput) {
  const { durationTicks } = initialReactorReadings;
  const survival = Math.floor(clamp(elapsedTicks, durationTicks) * 300 / durationTicks);
  const integrity = clamp(finalResources.integrity, 100) * 2;
  const energy = clamp(finalResources.energy, 100);
  const stability = 100 - clamp(finalResources.temperature, 100);
  const cooperation = cooperationComplete ? 100 : 0;
  const victory = outcome.result === 'victory' ? 200 : 0;
  const total = Math.floor(clamp(survival + integrity + energy + stability + cooperation + victory, 1000));
  return { survival, integrity, energy, stability, cooperation, victory, total };
}

export function calculateTeamScore(input: RoundScoreInput) {
  return calculateTeamScoreBreakdown(input).total;
}
