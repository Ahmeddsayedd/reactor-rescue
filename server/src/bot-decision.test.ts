import { expect, it } from 'vitest';
import type { PlayerRole } from '../../shared/src/multiplayer.ts';
import { decideBotAction } from './bot-decision.ts';
import { coolReactor, initializeReactorSimulation } from './reactor-simulation.ts';
import { dispatchRoundAction } from './round-action-dispatcher.ts';
import { CrewSeatState, SynchronizedRoomState } from './room-state.ts';

function fixture(temperature = 80, role: PlayerRole = 'engineer', isBot = true) {
  const state = new SynchronizedRoomState({ phase: 'active', roundId: 'live' });
  const seat = new CrewSeatState({ isBot, connected: !isBot, role });
  state.crew.set('seat', seat);
  const simulation = initializeReactorSimulation();
  Object.assign(simulation.readings, { temperature, energy: 6, elapsedTicks: 10 });
  const decide = () => decideBotAction(state, simulation, 'seat', 'action-10');
  return { state, seat, simulation, decide };
}

it.each([
  [59, undefined], [60, 'normal'], [79, 'normal'], [80, 'urgent'],
] as const)('evaluates a fixed snapshot at temperature %i', (temperature, priority) => {
  const { state, simulation, decide } = fixture(temperature);
  const priorState = state.toJSON();
  const priorSimulation = structuredClone(simulation);
  const expected = priority && {
    priority,
    expectedTemperatureReduction: 12,
    action: { scope: 'round', roundId: 'live', requestId: 'action-10', intent: { kind: 'cool' } },
  };
  expect(decide()).toEqual(expected);
  expect(fixture(temperature).decide()).toEqual(expected);
  expect(state.toJSON()).toEqual(priorState);
  expect(simulation).toEqual(priorSimulation);
});

it('requires full energy and waits until its own cooling cooldown expires', () => {
  const { simulation, decide } = fixture();
  simulation.readings.energy = 5;
  expect(decide()).toBeUndefined();
  simulation.readings.energy = 6;
  simulation.cooldownsBySeat.set('seat', new Map([['cool', 11]]));
  simulation.cooldownsBySeat.set('other-seat', new Map([['cool', 14]]));
  expect(decide()).toBeUndefined();
  simulation.readings.elapsedTicks = 11;
  expect(decide()?.action.intent).toEqual({ kind: 'cool' });
});

it('requires an active round and an authoritative bot specialty', () => {
  const { state, seat, simulation, decide } = fixture();
  for (const phase of ['lobby', 'ended'] as const) {
    state.phase = phase;
    expect(decide()).toBeUndefined();
  }
  state.phase = 'active';
  expect(decideBotAction(state, simulation, 'missing', 'action-10')).toBeUndefined();
  seat.isBot = false;
  expect(decide()).toBeUndefined();
  seat.isBot = true;
  seat.role = undefined;
  expect(decide()).toBeUndefined();
});

it.each([
  ['engineer', 12], ['operator', 10], ['technician', 10], ['commander', 10],
] as const)('applies the same authoritative cooling for human and bot %s seats', (role, reduction) => {
  const bot = fixture(80, role);
  const human = fixture(80, role, false);
  const decision = bot.decide();
  expect(decision?.expectedTemperatureReduction).toBe(reduction);
  if (!decision) throw new Error('Expected cooling decision');
  for (const { state, simulation, seat } of [human, bot]) {
    const source = { kind: seat.isBot ? 'bot' : 'human', seatId: 'seat' } as const;
    const dispatch = (action = decision.action) =>
      dispatchRoundAction(state, source, action, simulation.acknowledgementsBySeat, {
        cool: ({ seatId, role }) => coolReactor(simulation, seatId, role),
      });

    simulation.readings.energy = 5;
    const before = { ...simulation.readings };
    expect(dispatch()).toBe('insufficient-energy');
    expect(simulation.readings).toEqual(before);
    expect(simulation.cooldownsBySeat.size).toBe(0);

    simulation.readings.energy = 6;
    expect(dispatch()).toBe('insufficient-energy');
    const accepted = { ...decision.action, requestId: 'next-attempt' };
    expect(dispatch(accepted)).toBeUndefined();
    expect(dispatch(accepted)).toBeUndefined();
    expect(dispatch({ ...accepted, requestId: 'during-cooldown' })).toBe('on-cooldown');
    expect(simulation.readings).toEqual({ ...before, temperature: 80 - reduction, energy: 0 });
    expect(simulation.cooldownsBySeat.get('seat')?.get('cool')).toBe(14);
  }
});
