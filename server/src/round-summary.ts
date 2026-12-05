import type { RoundId, RoundSummary } from '../../shared/src/multiplayer.ts';
import type { SynchronizedRoomState } from './room-state.ts';
import { calculateTeamScoreBreakdown, type RoundScoreInput } from './team-score.ts';

export function captureRoundCrew(crew: SynchronizedRoomState['crew']): RoundSummary['crew'] {
  return [...crew.entries()]
    .sort(([, first], [, second]) => (first.joinOrder ?? 0) - (second.joinOrder ?? 0))
    .map(([seatId, { playerId, displayName, role, isBot }]) => ({ seatId, playerId, displayName, role, isBot }));
}

export function createRoundSummary(roundId: RoundId, result: RoundScoreInput, crew: RoundSummary['crew']): RoundSummary {
  const { total: finalScore, ...scoreBreakdown } = calculateTeamScoreBreakdown(result);
  const { temperature, energy, integrity } = result.finalResources;
  return Object.freeze({
    roundId,
    elapsedTicks: result.elapsedTicks,
    cooperationComplete: result.cooperationComplete,
    outcome: Object.freeze({ ...result.outcome }),
    finalResources: Object.freeze({ temperature, energy, integrity }),
    finalScore,
    scoreBreakdown: Object.freeze(scoreBreakdown),
    crew: Object.freeze(crew.map((seat) => Object.freeze({ ...seat }))),
  });
}
