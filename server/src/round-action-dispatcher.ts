import type { ActionRejectionCode, ActionRequest, PlayerRole, RoundIntent } from '../../shared/src/multiplayer.ts';
import { hasIdentityClaim, isActionId, isPlayerRole, isRecord } from './action-validation.ts';
import type { SynchronizedRoomState } from './room-state.ts';

type RoundAction = Extract<ActionRequest, { scope: 'round' }>;
type ActionSource = { seatId: string; kind: 'human' | 'bot' };
type ValidatedAction = { seatId: string; role: PlayerRole; action: RoundAction };
type ActionHandlers = Partial<Record<RoundIntent['kind'], (action: ValidatedAction) => ActionRejectionCode | undefined>>;

function parseRoundIntent(intent: Record<string, unknown>): RoundIntent | undefined {
  const { kind } = intent;
  switch (kind) {
    case 'cool':
    case 'route-power':
    case 'repair':
    case 'request-coordinated-repair':
      if (Object.keys(intent).length === 1) return { kind };
      return;
    case 'confirm-coordinated-repair':
      if (Object.keys(intent).length === 2 && isActionId(intent.cooperationRequestId)) {
        return { kind, cooperationRequestId: intent.cooperationRequestId };
      }
  }
}

/** Source is supplied by the server, from a live connection or a trusted bot scheduler. */
export function dispatchRoundAction(
  state: SynchronizedRoomState,
  source: ActionSource | undefined,
  payload: unknown,
  handlers: ActionHandlers = {},
): ActionRejectionCode | undefined {
  if (!isRecord(payload) || payload.scope !== 'round') return 'invalid-payload';
  const { requestId, roundId, intent } = payload;
  if (hasIdentityClaim(payload) || Object.hasOwn(payload, 'role')
    || (isRecord(intent) && (hasIdentityClaim(intent) || Object.hasOwn(intent, 'role')))) {
    return 'identity-claim-not-allowed';
  }
  if (!isActionId(requestId) || !isActionId(roundId) || !isRecord(intent)
    || !Object.keys(payload).every((key) => ['scope', 'requestId', 'roundId', 'intent'].includes(key))) {
    return 'invalid-payload';
  }
  const parsedIntent = parseRoundIntent(intent);
  if (!parsedIntent) return 'invalid-payload';
  if (state.phase !== 'active') return 'wrong-phase';
  if (!state.roundId || state.roundId !== roundId) return 'wrong-round';
  if (!source) return 'seat-not-eligible';
  const seat = state.crew.get(source.seatId);
  if (!seat || (source.kind === 'human' ? !seat.connected || seat.isBot : !seat.isBot)) return 'seat-not-eligible';
  if (!isPlayerRole(seat.role)) return 'role-required';
  const handle = handlers[parsedIntent.kind];
  if (!handle) return 'invalid-payload';
  return handle({
    seatId: source.seatId,
    role: seat.role,
    action: { scope: 'round', requestId, roundId: state.roundId, intent: parsedIntent },
  });
}
