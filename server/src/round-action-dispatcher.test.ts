import { expect, it, vi } from 'vitest';
import { dispatchRoundAction, type RoundActionHistory } from './round-action-dispatcher.ts';
import { CrewSeatState, SynchronizedRoomState } from './room-state.ts';

const request = { scope: 'round', roundId: 'live', requestId: 'action-1', intent: { kind: 'cool' } };
const human = { kind: 'human', seatId: 'human-seat' } as const;
const bot = { kind: 'bot', seatId: 'bot-seat' } as const;

function activeRoom() {
  const state = new SynchronizedRoomState({ phase: 'active', roundId: 'live' });
  state.crew.set(human.seatId, new CrewSeatState({ connected: true, role: 'engineer' }));
  state.crew.set(bot.seatId, new CrewSeatState({ isBot: true, role: 'operator' }));
  return state;
}

it('dispatches both server-resolved actor types through the same handler', () => {
  const state = activeRoom();
  const cool = vi.fn();
  const history: RoundActionHistory = new Map();
  expect(dispatchRoundAction(state, human, request, history, { cool })).toBeUndefined();
  expect(dispatchRoundAction(state, bot, request, history, { cool })).toBeUndefined();
  expect(cool.mock.calls).toEqual([
    [{ seatId: human.seatId, role: 'engineer', action: request }],
    [{ seatId: bot.seatId, role: 'operator', action: request }],
  ]);
});

it('rejects malformed, spoofed, stale, and ineligible requests before calling a handler', () => {
  const state = activeRoom();
  const cool = vi.fn();
  const history: RoundActionHistory = new Map();
  const snapshot = state.toJSON();
  const cases = [
    [human, null, 'invalid-payload'],
    [human, { ...request, requestId: '' }, 'invalid-payload'],
    [human, { ...request, requestId: 'x'.repeat(129) }, 'invalid-payload'],
    [human, { ...request, roundId: 'old' }, 'wrong-round'],
    [human, { ...request, seatId: bot.seatId }, 'identity-claim-not-allowed'],
    [human, { ...request, intent: { kind: 'cool', role: 'operator' } }, 'identity-claim-not-allowed'],
    [human, { ...request, intent: { kind: 'cool', temperature: 0 } }, 'invalid-payload'],
    [human, { ...request, intent: { kind: 'confirm-coordinated-repair' } }, 'invalid-payload'],
    [human, { ...request, intent: { kind: 'unknown' } }, 'invalid-payload'],
    [undefined, request, 'seat-not-eligible'],
    [{ kind: 'human', seatId: bot.seatId }, request, 'seat-not-eligible'],
    [{ kind: 'bot', seatId: human.seatId }, request, 'seat-not-eligible'],
  ] as const;
  for (const [source, payload, rejection] of cases) {
    expect(dispatchRoundAction(state, source, payload, history, { cool })).toBe(rejection);
  }
  expect(history.size).toBe(0);
  expect(dispatchRoundAction(state, human, request, history)).toBe('invalid-payload');
  expect(state.toJSON()).toEqual(snapshot);
  state.phase = 'ended';
  expect(dispatchRoundAction(state, human, request, history, { cool })).toBe('wrong-phase');
  state.phase = 'active';
  const seat = state.crew.get(human.seatId);
  if (!seat) throw new Error('Expected human seat');
  seat.role = undefined;
  expect(dispatchRoundAction(state, human, request, history, { cool })).toBe('role-required');
  expect(cool).not.toHaveBeenCalled();
});

it('replays the original result, rejects conflicting intents, and isolates rounds and seats', () => {
  const state = activeRoom();
  const history: RoundActionHistory = new Map();
  const cool = vi.fn(() => {
    state.energy -= 6;
    return undefined;
  });
  const repair = vi.fn(() => 'insufficient-energy' as const);
  const dispatch = (source = human, payload: unknown = request) =>
    dispatchRoundAction(state, source, payload, history, { cool, repair });
  expect(dispatch()).toBeUndefined();
  expect(dispatch()).toBeUndefined();
  expect(state.energy).toBe(64);
  expect(dispatch(human, { ...request, intent: { kind: 'repair' } })).toBe('request-id-conflict');
  expect(state.energy).toBe(64);
  const rejected = { ...request, requestId: 'another', intent: { kind: 'repair' } };
  expect(dispatch(human, rejected)).toBe('insufficient-energy');
  expect(dispatch(human, rejected)).toBe('insufficient-energy');
  expect(repair).toHaveBeenCalledTimes(1);
  expect(dispatchRoundAction(state, bot, request, history, { cool })).toBeUndefined();
  expect(state.energy).toBe(58);

  state.roundId = 'next';
  const nextHistory: RoundActionHistory = new Map();
  const nextCool = vi.fn();
  expect(dispatchRoundAction(state, human, request, nextHistory, { cool: nextCool })).toBe('wrong-round');
  expect(dispatchRoundAction(state, human, { ...request, roundId: 'next' }, nextHistory, { cool: nextCool })).toBeUndefined();
  expect(nextCool).toHaveBeenCalledTimes(1);
});

it('bounds history without evicting results that could be retried', () => {
  const state = activeRoom();
  const history: RoundActionHistory = new Map();
  const cool = vi.fn();
  for (let index = 0; index < 256; index++) {
    expect(dispatchRoundAction(state, human, { ...request, requestId: String(index) }, history, { cool })).toBeUndefined();
  }
  expect(dispatchRoundAction(state, human, request, history, { cool })).toBe('action-history-full');
  expect(dispatchRoundAction(state, human, { ...request, requestId: '0' }, history, { cool })).toBeUndefined();
  expect(cool).toHaveBeenCalledTimes(256);
  expect(history.get(human.seatId)?.size).toBe(256);
});

it('allows a takeover bot to act on the same seat without inheriting the human request history', () => {
  const state = activeRoom();
  const history: RoundActionHistory = new Map();
  const cool = vi.fn();
  const handlers = { cool };
  for (let index = 0; index < 256; index++) {
    expect(dispatchRoundAction(state, human, { ...request, requestId: String(index) }, history, handlers)).toBeUndefined();
  }
  const seat = state.crew.get(human.seatId)!;
  seat.connected = false;
  seat.isBot = true;
  const takeover = { kind: 'bot', seatId: human.seatId } as const;
  const reusedId = { ...request, requestId: '0' };
  expect(dispatchRoundAction(state, human, reusedId, history, handlers)).toBe('seat-not-eligible');
  expect(dispatchRoundAction(state, takeover, reusedId, history, handlers)).toBeUndefined();
  expect(dispatchRoundAction(state, takeover, reusedId, history, handlers)).toBeUndefined();
  expect(dispatchRoundAction(state, takeover, request, history, handlers)).toBeUndefined();
  expect(cool).toHaveBeenCalledTimes(258);
});
