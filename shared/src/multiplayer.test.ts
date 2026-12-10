import { expect, expectTypeOf, it } from 'vitest';
import { ACTION_REJECTION_CODES, PLAYER_ROLES } from './multiplayer.ts';
import type { ActionAcknowledgement, ActionRequest, RoundOutcome, RoundState } from './multiplayer.ts';

it('round-trips lobby intents and a rejected cooperation confirmation on the wire', () => {
  const requests = [
    { scope: 'lobby', requestId: 'a1', intent: { kind: 'select-role', role: 'technician' } },
    { scope: 'lobby', requestId: 'a2', intent: { kind: 'set-ready', ready: true } },
    { scope: 'lobby', requestId: 'a3', intent: { kind: 'remove-bot', botSeatId: 'seat-2' } },
    {
      scope: 'round', requestId: 'a4', roundId: 'round-1',
      intent: { kind: 'confirm-coordinated-repair', cooperationRequestId: 'repair-1' },
    },
  ] satisfies ActionRequest[];
  const acknowledgement = {
    scope: 'round', requestId: 'a4', roundId: 'round-1', result: 'rejected', code: 'same-seat',
  } satisfies ActionAcknowledgement;

  const received = JSON.parse(JSON.stringify({ requests, acknowledgement }));
  expect(received.requests).toEqual(requests);
  expect(received.acknowledgement).toEqual(acknowledgement);
  expect(ACTION_REJECTION_CODES).toContain(received.acknowledgement.code);
  expect(PLAYER_ROLES).toContain(received.requests[0].intent.role);
});

it('preserves the stable role and rejection vocabularies', () => {
  expect(PLAYER_ROLES).toEqual(['engineer', 'operator', 'technician', 'commander']);
  expect(ACTION_REJECTION_CODES).toEqual([
    'rate-limited', 'invalid-payload', 'wrong-phase', 'wrong-round', 'request-id-conflict', 'action-history-full',
    'seat-not-eligible', 'host-required',
    'room-full', 'capacity-below-occupancy', 'bot-not-found', 'role-required', 'role-unavailable',
    'lobby-not-ready', 'on-cooldown', 'insufficient-energy', 'repair-request-already-open',
    'repair-request-not-active', 'same-seat', 'cooperation-already-complete',
    'shutdown-temperature-too-low', 'shutdown-request-already-open', 'shutdown-request-not-active', 'shutdown-already-used',
    'invalid-display-name', 'display-name-too-long', 'identity-claim-not-allowed', 'invalid-capacity', 'invalid-role',
  ]);
});

it('narrows request, acknowledgement and round phases to their valid fields', () => {
  type LobbyRequest = Extract<ActionRequest, { scope: 'lobby' }>;
  type RoundRequest = Extract<ActionRequest, { scope: 'round' }>;
  type RejectedRoundAction = Extract<ActionAcknowledgement, { scope: 'round'; result: 'rejected' }>;
  type ActiveRound = Extract<RoundState, { phase: 'active' }>;

  expectTypeOf<Extract<LobbyRequest['intent'], { kind: 'cool' }>>().toEqualTypeOf<never>();
  expectTypeOf<{ scope: 'round'; requestId: string; intent: { kind: 'cool' } }>().not.toExtend<RoundRequest>();
  expectTypeOf<Extract<RoundRequest['intent'], { kind: 'confirm-coordinated-repair' }>>()
    .toEqualTypeOf<{ kind: 'confirm-coordinated-repair'; cooperationRequestId: string }>();
  expectTypeOf<{ scope: 'round'; requestId: string; roundId: string; result: 'rejected' }>()
    .not.toExtend<RejectedRoundAction>();
  expectTypeOf<ActiveRound>().not.toHaveProperty('summary');
  expectTypeOf<Extract<ActionRequest, { actorId: unknown }>>().toEqualTypeOf<never>();
  expectTypeOf<Extract<RoundRequest['intent'], { actorId: unknown } | { temperature: unknown }
    | { energy: unknown } | { integrity: unknown }>>().toEqualTypeOf<never>();
  expectTypeOf<{ result: 'victory'; reason: 'meltdown' }>().not.toExtend<RoundOutcome>();
});
