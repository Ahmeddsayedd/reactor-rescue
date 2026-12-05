import { expect, it } from 'vitest';
import { CrewSeatState, SynchronizedRoomState } from './room-state.ts';
import { captureRoundCrew, createRoundSummary } from './round-summary.ts';

it('freezes the full terminal summary without retaining live outcome, readings, or seat references', () => {
  const state = new SynchronizedRoomState();
  const human = new CrewSeatState({ joinOrder: 1, playerId: 'player-1', displayName: 'Ada', role: 'engineer' });
  const bot = new CrewSeatState({ joinOrder: 2, playerId: 'player-2', displayName: 'Bot', role: 'operator', isBot: true });
  state.crew.set('bot-seat', bot);
  state.crew.set('human-seat', human);
  const roster = captureRoundCrew(state.crew);
  const outcome = { result: 'defeat', reason: 'meltdown' } as const;
  const result = {
    outcome: { ...outcome },
    elapsedTicks: 50,
    finalResources: { temperature: 100, energy: 20, integrity: 68 },
    cooperationComplete: false,
  };
  const summary = createRoundSummary('round-1', result, roster);

  human.displayName = 'Changed';
  state.crew.delete('bot-seat');
  result.finalResources.energy = 0;
  expect(summary).toEqual({
    roundId: 'round-1', outcome, elapsedTicks: 50,
    finalResources: { temperature: 100, energy: 20, integrity: 68 },
    cooperationComplete: false, finalScore: 239,
    scoreBreakdown: { survival: 83, integrity: 136, energy: 20, stability: 0, cooperation: 0, victory: 0 },
    crew: [
      { seatId: 'human-seat', playerId: 'player-1', displayName: 'Ada', role: 'engineer', isBot: false },
      { seatId: 'bot-seat', playerId: 'player-2', displayName: 'Bot', role: 'operator', isBot: true },
    ],
  });
  expect(summary.outcome).not.toBe(result.outcome);
  expect(summary.finalResources).not.toBe(result.finalResources);
  for (const value of [summary, summary.outcome, summary.finalResources, summary.scoreBreakdown, summary.crew, ...summary.crew]) {
    expect(Object.isFrozen(value)).toBe(true);
  }
});
