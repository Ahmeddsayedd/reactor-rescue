import type { ActionRejectionCode, ActionRequest, PlayerRole, RoundIntent } from '../../shared/src/multiplayer.ts';
import { hasIdentityClaim, isActionId, isPlayerRole, isRecord } from './action-validation.ts';
import type { SynchronizedRoomState } from './room-state.ts';

type RoundAction = Extract<ActionRequest, { scope: 'round' }>;
export type RoundActionSource = { seatId: string } & (
  { kind: 'human'; actionGeneration: string } | { kind: 'bot' }
);
type ValidatedAction = { seatId: string; role: PlayerRole; action: RoundAction };
type ActionHandlers = Partial<Record<RoundIntent['kind'], (action: ValidatedAction) => ActionRejectionCode | undefined>>;
type ActionRecord = { fingerprint: string; rejection: ActionRejectionCode | undefined };
export type RoundActionHistory = Map<string, Map<string, ActionRecord>>;
const MAX_ACTIONS_PER_SEAT = 256;

function parseRoundIntent(intent: Record<string, unknown>): RoundIntent | undefined {
  const { kind } = intent;
  switch (kind) {
    case 'cool':
    case 'route-power':
    case 'repair':
    case 'request-coordinated-repair':
    case 'arm-emergency-shutdown':
      if (Object.keys(intent).length === 1) return { kind };
      return;
    case 'confirm-coordinated-repair':
    case 'confirm-emergency-shutdown':
      if (Object.keys(intent).length === 2 && isActionId(intent.cooperationRequestId)) {
        return { kind, cooperationRequestId: intent.cooperationRequestId };
      }
  }
}

/** Source is supplied by the server, from a live connection or a trusted bot scheduler. */
export function dispatchRoundAction(
  state: SynchronizedRoomState,
  source: RoundActionSource | undefined,
  payload: unknown,
  history: RoundActionHistory | undefined,
  handlers: ActionHandlers = {},
): ActionRejectionCode | undefined {
  if (!isRecord(payload) || payload.scope !== 'round') return 'invalid-payload';
  const { requestId, roundId, intent, actionGeneration } = payload;
  if (hasIdentityClaim(payload) || Object.hasOwn(payload, 'role')
    || (isRecord(intent) && (hasIdentityClaim(intent) || Object.hasOwn(intent, 'role')))) {
    return 'identity-claim-not-allowed';
  }
  if (!isActionId(requestId) || !isActionId(roundId) || !isRecord(intent)
    || !Object.keys(payload).every((key) => ['scope', 'requestId', 'roundId', 'intent', 'actionGeneration'].includes(key))) {
    return 'invalid-payload';
  }
  const parsedIntent = parseRoundIntent(intent);
  if (!parsedIntent) return 'invalid-payload';
  if (state.phase !== 'active' || !history) return 'wrong-phase';
  if (!state.roundId || state.roundId !== roundId) return 'wrong-round';
  if (!source) return 'seat-not-eligible';
  if (source.kind === 'human' && actionGeneration !== source.actionGeneration) return 'seat-not-eligible';
  if (source.kind === 'bot' && Object.hasOwn(payload, 'actionGeneration')) return 'invalid-payload';
  const seat = state.crew.get(source.seatId);
  if (!seat || (source.kind === 'human' ? !seat.connected || seat.isBot : !seat.isBot)) return 'seat-not-eligible';
  if (!isPlayerRole(seat.role)) return 'role-required';
  const fingerprint = JSON.stringify(parsedIntent);
  // Human request history survives a connection change. A takeover bot gets
  // its own history so the former human's requests cannot block its actions.
  const historyKey = source.kind === 'bot' ? `bot:${source.seatId}` : source.seatId;
  const records = history.get(historyKey) ?? new Map<string, ActionRecord>();
  const previous = records.get(requestId);
  if (previous) return previous.fingerprint === fingerprint ? previous.rejection : 'request-id-conflict';
  // Keep old IDs until the round ends so a retry can never execute after eviction.
  if (records.size >= MAX_ACTIONS_PER_SEAT) return 'action-history-full';
  const handle = handlers[parsedIntent.kind];
  const rejection = handle ? handle({
    seatId: source.seatId,
    role: seat.role,
    action: { scope: 'round', requestId, roundId: state.roundId, intent: parsedIntent },
  }) : 'invalid-payload';
  records.set(requestId, { fingerprint, rejection });
  history.set(historyKey, records);
  return rejection;
}
