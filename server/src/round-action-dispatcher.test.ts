import { expect, it, vi } from 'vitest';
import { dispatchRoundAction } from './round-action-dispatcher.ts';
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
  expect(dispatchRoundAction(state, human, request, { cool })).toBeUndefined();
  expect(dispatchRoundAction(state, bot, request, { cool })).toBeUndefined();
  expect(cool.mock.calls).toEqual([
    [{ seatId: human.seatId, role: 'engineer', action: request }],
    [{ seatId: bot.seatId, role: 'operator', action: request }],
  ]);
});

it('rejects malformed, spoofed, stale, and ineligible requests before calling a handler', () => {
  const state = activeRoom();
  const cool = vi.fn();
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
    expect(dispatchRoundAction(state, source, payload, { cool })).toBe(rejection);
  }
  expect(dispatchRoundAction(state, human, request)).toBe('invalid-payload');
  expect(state.toJSON()).toEqual(snapshot);
  state.phase = 'expired';
  expect(dispatchRoundAction(state, human, request, { cool })).toBe('wrong-phase');
  state.phase = 'active';
  const seat = state.crew.get(human.seatId);
  if (!seat) throw new Error('Expected human seat');
  seat.role = undefined;
  expect(dispatchRoundAction(state, human, request, { cool })).toBe('role-required');
  expect(cool).not.toHaveBeenCalled();
});
