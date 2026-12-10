import { expect, it } from 'vitest';
import type { PlayerRole, RoundIntent } from '../../shared/src/multiplayer.ts';
import { decideBotAction } from './bot-decision.ts';
import {
  armEmergencyShutdown, confirmCoordinatedRepair, confirmEmergencyShutdown, coolReactor,
  initializeReactorSimulation, repairReactor, requestCoordinatedRepair, routeReactorPower,
} from './reactor-simulation.ts';
import { dispatchRoundAction } from './round-action-dispatcher.ts';
import { CrewSeatState, SynchronizedRoomState } from './room-state.ts';

function actionSource(isBot: boolean) {
  return isBot ? { kind: 'bot', seatId: 'seat' } as const
    : { kind: 'human', seatId: 'seat', actionGeneration: 'live-generation' } as const;
}

function fixture(temperature = 80, role: PlayerRole = 'engineer', isBot = true, energy = 6) {
  const state = new SynchronizedRoomState({ phase: 'active', roundId: 'live' });
  const seat = new CrewSeatState({ isBot, connected: !isBot, role });
  state.crew.set('seat', seat);
  const simulation = initializeReactorSimulation();
  simulation.cooperation.complete = true;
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

it.each([
  [76, 8, undefined], [75, 8, 'normal'], [41, 8, 'normal'], [40, 8, 'urgent'], [40, 7, undefined],
] as const)('evaluates ordinary repair at integrity %i and energy %i', (integrity, energy, priority) => {
  const { simulation, decide } = fixture(59, 'technician', true, energy);
  simulation.readings.integrity = integrity;
  simulation.cooldownsBySeat.set('seat', new Map([['route-power', 12]]));
  const expected = priority && {
    priority,
    expectedIntegrityRecovery: 14,
    action: { scope: 'round', roundId: 'live', requestId: 'action-10', intent: { kind: 'repair' } },
  };
  const before = structuredClone(simulation);
  expect(decide()).toEqual(expected);
  expect(decide()).toEqual(expected);
  expect(simulation).toEqual(before);
  simulation.cooldownsBySeat.set('seat', new Map([['repair', 11], ['route-power', 12]]));
  expect(decide()).toBeUndefined();
  simulation.readings.elapsedTicks = 11;
  expect(decide()).toEqual(expected);
});

it.each([true, false])('dispatches the same Technician repair when isBot is %s', (isBot) => {
  const { state, simulation, decide } = fixture(59, 'technician', isBot, 8);
  simulation.readings.integrity = 75;
  simulation.cooldownsBySeat.set('seat', new Map([['route-power', 12]]));
  const action = { scope: 'round', roundId: 'live', requestId: 'action-10', intent: { kind: 'repair' } };
  if (isBot) expect(decide()?.action).toEqual(action);
  const source = actionSource(isBot);
  const payload = source.kind === 'human' ? { ...action, actionGeneration: source.actionGeneration } : action;
  expect(dispatchRoundAction(state, source, payload, simulation.acknowledgementsBySeat, {
    repair: ({ seatId, role }) => repairReactor(simulation, seatId, role),
  })).toBeUndefined();
  expect(simulation.readings).toMatchObject({ integrity: 89, energy: 0 });
  expect(simulation.cooldownsBySeat.get('seat')?.get('repair')).toBe(15);
});

it('orders the eligible actions as conditions change', () => {
  const { state, simulation, decide } = fixture(90, 'commander', true, 12);
  state.crew.set('human', new CrewSeatState({ connected: true, role: 'engineer' }));
  const pending = { id: 'human-request', requestingSeatId: 'human', lastEligibleTick: 10 };
  simulation.cooperation = { complete: false, request: pending };
  simulation.shutdown.request = pending;
  simulation.readings.integrity = 40;
  const cooldowns = new Map<'cool' | 'route-power' | 'repair' | 'arm-emergency-shutdown', number>();
  simulation.cooldownsBySeat.set('seat', cooldowns);
  const kind = () => decide()?.action.intent.kind;

  expect(kind()).toBe('confirm-emergency-shutdown');
  simulation.shutdown.request = null;
  expect(kind()).toBe('cool');
  cooldowns.set('cool', 11);
  expect(kind()).toBe('arm-emergency-shutdown');
  cooldowns.set('arm-emergency-shutdown', 11);
  expect(kind()).toBe('confirm-coordinated-repair');
  simulation.cooperation.request = null;
  simulation.readings.temperature = 60;
  expect(kind()).toBe('route-power');
  cooldowns.set('route-power', 11);
  expect(kind()).toBe('repair');
  simulation.readings.integrity = 75;
  cooldowns.delete('cool');
  expect(kind()).toBe('request-coordinated-repair');
  simulation.cooperation.complete = true;
  simulation.readings.energy = 21;
  cooldowns.delete('route-power');
  expect(kind()).toBe('cool');
  cooldowns.set('cool', 11);
  expect(kind()).toBe('route-power');
  cooldowns.set('route-power', 11);
  expect(kind()).toBe('repair');
  cooldowns.set('repair', 11);
  expect(kind()).toBeUndefined();
});

it('initiates the incomplete objective at full integrity and respects request cooldown and completion', () => {
  const { simulation, decide } = fixture(59, 'commander', true, 70);
  simulation.readings.integrity = 100;
  simulation.cooperation.complete = false;
  simulation.cooldownsBySeat.set('seat', new Map([['request-coordinated-repair', 11]]));
  expect(decide()).toBeUndefined();
  simulation.readings.elapsedTicks = 11;
  expect(decide()?.action.intent.kind).toBe('request-coordinated-repair');
  simulation.cooperation.complete = true;
  expect(decide()).toBeUndefined();
});

it.each([
  ['repair', 59, 8, 'confirm-coordinated-repair'],
  ['shutdown', 80, 12, 'confirm-emergency-shutdown'],
] as const)('checks the %s request window, distinct seat and cost', (type, temperature, energy, kind) => {
  const { state, simulation, decide } = fixture(temperature, 'engineer', true, energy);
  state.crew.set('human', new CrewSeatState({ connected: true, role: 'commander' }));
  simulation.cooperation.complete = type !== 'repair';
  const target = type === 'repair' ? simulation.cooperation : simulation.shutdown;
  const pending = { id: 'pending', requestingSeatId: 'human', lastEligibleTick: 10 };
  target.request = pending;
  simulation.cooldownsBySeat.set('seat', new Map([['route-power', 12], ['cool', 12]]));
  expect(decide()?.action.intent).toEqual({ kind, cooperationRequestId: 'pending' });
  simulation.readings.energy = energy - 1;
  expect(decide()).toBeUndefined();
  simulation.readings.energy = energy;
  pending.requestingSeatId = 'seat';
  expect(decide()).toBeUndefined();
  pending.requestingSeatId = 'human';
  if (type === 'shutdown') {
    simulation.readings.temperature = 79;
    expect(decide()).toBeUndefined();
    simulation.readings.temperature = 80;
  }
  simulation.readings.elapsedTicks = 11;
  expect(decide()?.action.intent.kind).not.toBe(kind);
});

it('arms shutdown from 90 even at zero energy and respects its one-use restriction', () => {
  const { simulation, decide } = fixture(89, 'commander', true, 0);
  expect(decide()).toBeUndefined();
  simulation.readings.temperature = 90;
  expect(decide()?.action.intent.kind).toBe('arm-emergency-shutdown');
  simulation.shutdown.used = true;
  expect(decide()).toBeUndefined();
});

it('leaves a bot-opened coordinated repair for a human and still manages resources', () => {
  const { state, simulation, decide } = fixture(65, 'engineer', true, 70);
  state.crew.set('requester', new CrewSeatState({ isBot: true, role: 'operator' }));
  simulation.cooperation.complete = false;
  simulation.cooperation.request = { id: 'repair', requestingSeatId: 'requester', lastEligibleTick: 10 };
  expect(decide()?.action.intent).toEqual({ kind: 'cool' });
  expect(simulation.cooperation.complete).toBe(false);
  state.crew.get('requester')!.isBot = false;
  expect(decide()?.action.intent).toEqual({ kind: 'confirm-coordinated-repair', cooperationRequestId: 'repair' });
});

it.each([true, false])('opens and completes both objectives with a human and bot (bot opens: %s)', (botOpens) => {
  const { state, simulation, decide } = fixture(59, botOpens ? 'commander' : 'engineer', true, 28);
  state.crew.set('human', new CrewSeatState({ connected: true, role: botOpens ? 'engineer' : 'commander' }));
  simulation.cooperation.complete = false;
  const bot = { kind: 'bot', seatId: 'seat' } as const;
  const human = { kind: 'human', seatId: 'human', actionGeneration: 'live-generation' } as const;
  const opener = botOpens ? bot : human;
  const confirmer = botOpens ? human : bot;
  const dispatch = (source: typeof bot | typeof human, requestId: string, intent: RoundIntent) =>
    dispatchRoundAction(state, source, {
      scope: 'round', roundId: 'live', requestId, intent,
      ...(source.kind === 'human' ? { actionGeneration: source.actionGeneration } : {}),
    }, simulation.acknowledgementsBySeat, {
      'request-coordinated-repair': ({ seatId, role }) => requestCoordinatedRepair(simulation, seatId, role, 'repair'),
      'confirm-coordinated-repair': ({ seatId, action }) => action.intent.kind === 'confirm-coordinated-repair'
        ? confirmCoordinatedRepair(simulation, seatId, action.intent.cooperationRequestId) : 'invalid-payload',
      'arm-emergency-shutdown': ({ seatId, role }) => armEmergencyShutdown(simulation, seatId, role, 'shutdown'),
      'confirm-emergency-shutdown': ({ seatId, action }) => action.intent.kind === 'confirm-emergency-shutdown'
        ? confirmEmergencyShutdown(simulation, seatId, action.intent.cooperationRequestId) : 'invalid-payload',
    });

  const request = { kind: 'request-coordinated-repair' } as const;
  const confirm = { kind: 'confirm-coordinated-repair', cooperationRequestId: 'repair' } as const;
  if (botOpens) expect(decide()?.action.intent).toEqual(request);
  expect(dispatch(opener, 'request', request)).toBeUndefined();
  expect(simulation.cooperation.request?.lastEligibleTick).toBe(20);
  expect(dispatch(opener, 'self-confirm', confirm)).toBe('same-seat');
  if (!botOpens) expect(decide()?.action.intent).toEqual(confirm);
  expect(dispatch(confirmer, 'confirm', confirm)).toBeUndefined();
  expect(dispatch(confirmer, 'confirm', confirm)).toBeUndefined();
  expect(simulation.cooperation.complete).toBe(true);
  expect(simulation.readings.energy).toBe(20);

  simulation.readings.temperature = 90;
  simulation.cooldownsBySeat.set('seat', new Map([['cool', 11]]));
  const arm = { kind: 'arm-emergency-shutdown' } as const;
  const shutdown = { kind: 'confirm-emergency-shutdown', cooperationRequestId: 'shutdown' } as const;
  if (botOpens) expect(decide()?.action.intent).toEqual(arm);
  expect(dispatch(opener, 'arm', arm)).toBeUndefined();
  expect(simulation.shutdown.request?.lastEligibleTick).toBe(19);
  expect(dispatch(opener, 'self-shutdown', shutdown)).toBe('same-seat');
  if (!botOpens) expect(decide()?.action.intent).toEqual(shutdown);
  expect(dispatch(confirmer, 'shutdown', shutdown)).toBeUndefined();
  expect(dispatch(confirmer, 'shutdown', shutdown)).toBeUndefined();
  expect(dispatch(opener, 'arm-again', arm)).toBe('shutdown-already-used');
  expect(simulation.shutdown.used).toBe(true);
  expect(simulation.readings).toMatchObject({ energy: 8, temperature: 60 });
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
    const source = actionSource(seat.isBot);
    const dispatch = (action = decision.action) =>
      dispatchRoundAction(state, source, source.kind === 'human' ? { ...action, actionGeneration: source.actionGeneration } : action,
        simulation.acknowledgementsBySeat, {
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
    const source = actionSource(seat.isBot);
    const dispatch = (requestId: string) => dispatchRoundAction(
      state, source, {
        ...decision.action, requestId, ...(source.kind === 'human' ? { actionGeneration: source.actionGeneration } : {}),
      }, simulation.acknowledgementsBySeat, {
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
