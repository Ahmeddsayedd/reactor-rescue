import { expect, it } from 'vitest';
import type { PlayerRole } from '../../shared/src/multiplayer.ts';
import { decideBotAction } from './bot-decision.ts';
import { coolReactor, initializeReactorSimulation, routeReactorPower } from './reactor-simulation.ts';
import { dispatchRoundAction } from './round-action-dispatcher.ts';
import { CrewSeatState, SynchronizedRoomState } from './room-state.ts';

function fixture(temperature = 80, role: PlayerRole = 'engineer', isBot = true, energy = 6) {
  const state = new SynchronizedRoomState({ phase: 'active', roundId: 'live' });
  const seat = new CrewSeatState({ isBot, connected: !isBot, role });
  state.crew.set('seat', seat);
  const simulation = initializeReactorSimulation();
  Object.assign(simulation.readings, { temperature, energy, elapsedTicks: 10 });
  const decide = () => decideBotAction(state, simulation, 'seat', 'action-10');
  return { state, seat, simulation, decide };
}

it.each([
  [59, undefined], [60, 'normal'], [79, 'normal'], [80, 'urgent'],
] as const)('evaluates a fixed snapshot at temperature %i', (temperature, priority) => {
  const { state, simulation, decide } = fixture(temperature, 'engineer', true, 70);
  const priorState = state.toJSON();
  const priorSimulation = structuredClone(simulation);
  const expected = priority && {
    priority,
    expectedTemperatureReduction: 12,
    action: { scope: 'round', roundId: 'live', requestId: 'action-10', intent: { kind: 'cool' } },
  };
  expect(decide()).toEqual(expected);
  expect(fixture(temperature, 'engineer', true, 70).decide()).toEqual(expected);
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
  expect(decision).toMatchObject({ expectedTemperatureReduction: reduction });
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

it.each([
  [46, undefined], [45, 'normal'], [21, 'normal'], [20, 'urgent'], [0, 'urgent'],
] as const)('evaluates a fixed routing snapshot at energy %i', (energy, priority) => {
  const { simulation, decide } = fixture(59, 'operator');
  simulation.readings.energy = energy;
  const before = structuredClone(simulation);
  const expected = priority && {
    priority,
    expectedEnergyRecovery: 20,
    action: { scope: 'round', roundId: 'live', requestId: 'action-10', intent: { kind: 'route-power' } },
  };
  expect(decide()).toEqual(expected);
  expect(decide()).toEqual(expected);
  expect(simulation).toEqual(before);
});

it.each([
  [78, 20, 'route-power', 'urgent'],
  [78, 21, 'cool', 'normal'],
  [79, 20, 'cool', 'normal'],
  [80, 20, 'cool', 'urgent'],
  [79, 5, undefined, undefined],
] as const)('selects by priority at temperature %i and energy %i', (temperature, energy, kind, priority) => {
  const { simulation, decide } = fixture(temperature);
  simulation.readings.energy = energy;
  expect(decide()?.action.intent.kind).toBe(kind);
  expect(decide()?.priority).toBe(priority);
});

it('waits for the routing cooldown and still considers independently eligible cooling', () => {
  const { simulation, decide, state } = fixture(58);
  simulation.cooldownsBySeat.set('seat', new Map([['route-power', 11]]));
  expect(decide()).toBeUndefined();
  simulation.readings.temperature = 60;
  expect(decide()?.action.intent.kind).toBe('cool');
  simulation.readings.elapsedTicks = 11;
  expect(decide()?.action.intent.kind).toBe('route-power');
  state.phase = 'ended';
  expect(decide()).toBeUndefined();
});

it.each([
  ['operator', 20], ['engineer', 18],
] as const)('dispatches bot and human routing under the same rules for %s seats', (role, recovery) => {
  const bot = fixture(78, role);
  const human = fixture(78, role, false);
  const decision = bot.decide();
  expect(decision).toMatchObject({ expectedEnergyRecovery: recovery, action: { intent: { kind: 'route-power' } } });
  if (!decision) throw new Error('Expected power routing decision');

  for (const { state, simulation, seat } of [human, bot]) {
    const source = { kind: seat.isBot ? 'bot' : 'human', seatId: 'seat' } as const;
    const dispatch = (requestId: string) => dispatchRoundAction(
      state, source, { ...decision.action, requestId }, simulation.acknowledgementsBySeat, {
        'route-power': ({ seatId, role }) => routeReactorPower(simulation, seatId, role),
      },
    );
    expect(dispatch('action-10')).toBeUndefined();
    expect(dispatch('action-10')).toBeUndefined();
    const accepted = { ...simulation.readings };
    expect(accepted).toMatchObject({ energy: 6 + recovery, temperature: 79 });
    expect(simulation.cooldownsBySeat.get('seat')?.get('route-power')).toBe(16);
    expect(dispatch('new-attempt')).toBe('on-cooldown');
    expect(simulation.readings).toEqual(accepted);

    simulation.readings.elapsedTicks = 16;
    expect(dispatch('new-attempt')).toBe('on-cooldown');
    expect(dispatch('after-cooldown')).toBeUndefined();
    expect(simulation.readings).toMatchObject({ energy: 6 + 2 * recovery, temperature: 80 });
  }
});
