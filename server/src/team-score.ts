import type { RoundSummary } from '../../shared/src/multiplayer.ts';
import { initialReactorReadings } from './reactor-simulation.ts';

function clamp(value: number, maximum: number) {
  return Number.isNaN(value) ? 0 : Math.min(maximum, Math.max(0, value));
}

export function calculateTeamScore({ outcome, elapsedTicks, finalResources, cooperationComplete }: RoundSummary) {
  const { durationTicks } = initialReactorReadings;
  const survival = Math.floor(clamp(elapsedTicks, durationTicks) * 300 / durationTicks);
  const integrity = clamp(finalResources.integrity, 100) * 2;
  const energy = clamp(finalResources.energy, 100);
  const stability = 100 - clamp(finalResources.temperature, 100);
  const cooperation = cooperationComplete ? 100 : 0;
  const victory = outcome.result === 'victory' ? 200 : 0;
  return Math.floor(clamp(survival + integrity + energy + stability + cooperation + victory, 1000));
}
