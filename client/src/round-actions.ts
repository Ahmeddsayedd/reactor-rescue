import type { ActionRejectionCode, ActionRequest, RoundIntent } from '../../shared/src/multiplayer.ts';
import {
  COOLING_COST, COOLING_REDUCTION, ENGINEER_COOLING_REDUCTION, COOLING_COOLDOWN_TICKS,
  ROUTING_RECOVERY, OPERATOR_ROUTING_RECOVERY, ROUTING_HEAT, ROUTING_COOLDOWN_TICKS,
  REPAIR_COST, REPAIR_RECOVERY, TECHNICIAN_REPAIR_RECOVERY, REPAIR_COOLDOWN_TICKS,
  COORDINATED_REPAIR_WINDOW, COMMANDER_REPAIR_WINDOW, COORDINATED_REQUEST_COOLDOWN_TICKS,
  COORDINATED_REPAIR_COST, COORDINATED_REPAIR_RECOVERY,
  SHUTDOWN_MINIMUM_TEMPERATURE, SHUTDOWN_WINDOW, COMMANDER_SHUTDOWN_WINDOW,
  SHUTDOWN_ARM_COOLDOWN_TICKS, SHUTDOWN_COST, SHUTDOWN_TEMPERATURE_REDUCTION,
} from '../../shared/src/reactor-actions.ts';
import type { createRoomConnection, RoomSnapshot } from './room-connection.ts';

type Snapshot = ReturnType<ReturnType<typeof createRoomConnection>['getSnapshot']>;
type RoundRequest = Extract<ActionRequest, { scope: 'round' }>;
type Kind = RoundIntent['kind'];

export const actionLabels: Record<Kind, string> = {
  cool: 'Cool reactor',
  'route-power': 'Route power',
  repair: 'Repair systems',
  'request-coordinated-repair': 'Request coordinated repair',
  'confirm-coordinated-repair': 'Assist coordinated repair',
  'arm-emergency-shutdown': 'Arm emergency shutdown',
  'confirm-emergency-shutdown': 'Confirm emergency shutdown',
};

const rejections: Partial<Record<ActionRejectionCode, string>> = {
  'rate-limited': 'Too many actions. Wait a moment and try again.',
  'wrong-phase': 'The round is no longer active.',
  'wrong-round': 'The round has changed.',
  'seat-not-eligible': 'Your seat is unavailable.',
  'role-required': 'Your specialty is unavailable.',
  'on-cooldown': 'This action is still on cooldown.',
  'insufficient-energy': 'The reactor has insufficient energy.',
  'repair-request-already-open': 'A repair request is already open.',
  'repair-request-not-active': 'The repair confirmation window expired or the request changed.',
  'same-seat': 'A different crew seat must confirm.',
  'cooperation-already-complete': 'Coordinated repair is already complete.',
  'shutdown-temperature-too-low': `Temperature must be at least ${SHUTDOWN_MINIMUM_TEMPERATURE}.`,
  'shutdown-request-already-open': 'A shutdown request is already open.',
  'shutdown-request-not-active': 'The shutdown confirmation window expired or the request changed.',
  'shutdown-already-used': 'Emergency shutdown has already been used.',
  'action-history-full': 'This seat has reached its action limit for the round.',
};

export function rejectionMessage(code: ActionRejectionCode) {
  return rejections[code] ?? 'The server rejected this action.';
}

export function getRoundActions(room: RoomSnapshot, seatId?: string, connectionAvailable = true) {
  const seat = seatId ? room.crew[seatId] : undefined;
  const role = seat?.role;
  const canAct = room.phase === 'active' && !!room.roundId && seat?.connected && !seat.isBot && !!role && connectionAvailable;
  const { elapsedTicks, energy, temperature, cooperationComplete, emergencyShutdownUsed } = room;
  const heatRequired = temperature < SHUTDOWN_MINIMUM_TEMPERATURE ? rejections['shutdown-temperature-too-low'] : undefined;
  const repair = room.coordinatedRepairRequest;
  const shutdown = room.emergencyShutdownRequest;

  function confirmationBlock(request: typeof repair) {
    if (!request || elapsedTicks > request.lastEligibleTick) return 'Waiting for an open request.';
    if (request.requestingSeatId === seatId) return 'Another crew seat must confirm your request.';
  }

  function action(kind: Kind, cost: number, effect: string, cooldown: number | 'Once per round',
    specialized = false, block?: string, intent?: RoundIntent) {
    const remaining = Math.max(0, (seat?.actionEligibleTicks?.[kind] ?? 0) - elapsedTicks);
    const cooldownStatus = remaining > 0 ? `Cooldown · ${remaining} ${remaining === 1 ? 'tick' : 'ticks'} remaining` : undefined;
    const unavailable = !canAct ? 'Gameplay actions unavailable.'
      : block ?? cooldownStatus ?? (energy < cost ? `Requires ${cost} energy.` : undefined);
    return { kind, label: actionLabels[kind], cost, effect, cooldown, cooldownStatus, specialized, unavailable, intent };
  }

  return {
    basic: [
      action('cool', COOLING_COST, `Lowers temperature by ${role === 'engineer' ? ENGINEER_COOLING_REDUCTION : COOLING_REDUCTION}.`,
        COOLING_COOLDOWN_TICKS, role === 'engineer', undefined, { kind: 'cool' }),
      action('route-power', 0, `Restores ${role === 'operator' ? OPERATOR_ROUTING_RECOVERY : ROUTING_RECOVERY} energy and raises temperature by ${ROUTING_HEAT}.`,
        ROUTING_COOLDOWN_TICKS, role === 'operator', undefined, { kind: 'route-power' }),
      action('repair', REPAIR_COST, `Restores ${role === 'technician' ? TECHNICIAN_REPAIR_RECOVERY : REPAIR_RECOVERY} integrity.`,
        REPAIR_COOLDOWN_TICKS, role === 'technician', undefined, { kind: 'repair' }),
    ],
    repair: [
      action('request-coordinated-repair', 0, `Opens confirmation for ${role === 'commander' ? COMMANDER_REPAIR_WINDOW : COORDINATED_REPAIR_WINDOW} ticks through the deadline.`,
        COORDINATED_REQUEST_COOLDOWN_TICKS, role === 'commander', cooperationComplete ? rejections['cooperation-already-complete']
          : repair && elapsedTicks <= repair.lastEligibleTick ? rejections['repair-request-already-open'] : undefined,
        { kind: 'request-coordinated-repair' }),
      action('confirm-coordinated-repair', COORDINATED_REPAIR_COST, `Restores ${COORDINATED_REPAIR_RECOVERY} integrity and completes the objective.`,
        'Once per round', false, cooperationComplete ? rejections['cooperation-already-complete'] : confirmationBlock(repair),
        repair && { kind: 'confirm-coordinated-repair', cooperationRequestId: repair.id }),
    ],
    shutdown: [
      action('arm-emergency-shutdown', 0, `Opens confirmation for ${role === 'commander' ? COMMANDER_SHUTDOWN_WINDOW : SHUTDOWN_WINDOW} ticks through the deadline.`,
        SHUTDOWN_ARM_COOLDOWN_TICKS, role === 'commander', emergencyShutdownUsed ? rejections['shutdown-already-used']
          : heatRequired ?? (shutdown && rejections['shutdown-request-already-open']), { kind: 'arm-emergency-shutdown' }),
      action('confirm-emergency-shutdown', SHUTDOWN_COST, `Lowers temperature by ${SHUTDOWN_TEMPERATURE_REDUCTION} and preserves integrity.`,
        'Once per round', false, emergencyShutdownUsed ? rejections['shutdown-already-used'] : confirmationBlock(shutdown) ?? heatRequired,
        shutdown && { kind: 'confirm-emergency-shutdown', cooperationRequestId: shutdown.id }),
    ],
  };
}

export type RoundSubmission = { request: RoundRequest; previousEligibleTick?: number };

export function roundActionReply(snapshot: Snapshot, submission: RoundSubmission) {
  if (snapshot.status !== 'connected' || snapshot.state?.phase !== 'active') return;
  const { roundId, requestId } = submission.request;
  const reply = snapshot.lastActionAcknowledgement;
  if (snapshot.state.roundId === roundId && reply?.scope === 'round'
    && reply.roundId === roundId && reply.requestId === requestId) return reply;
}

export function submissionStatus(snapshot: Snapshot, submission: RoundSubmission) {
  const { request, previousEligibleTick } = submission;
  if (snapshot.status !== 'connected' || snapshot.state?.phase !== 'active' || snapshot.state.roundId !== request.roundId) return;
  const reply = roundActionReply(snapshot, submission);
  if (!reply) {
    return { pending: true, message: 'Waiting for server acknowledgement.' };
  }
  if (reply.result === 'rejected') return { pending: false, message: rejectionMessage(reply.code), rejected: true };
  // An acknowledgement can arrive ahead of the state patch carrying the action's effects.
  const room = snapshot.state;
  const kind = request.intent.kind;
  const applied = kind === 'confirm-coordinated-repair' ? room.cooperationComplete
    : kind === 'confirm-emergency-shutdown' ? room.emergencyShutdownUsed
      : snapshot.seatId && room.crew[snapshot.seatId]?.actionEligibleTicks?.[kind] !== previousEligibleTick;
  return { pending: !applied, message: applied ? 'Accepted by server.' : 'Accepted. Waiting for reactor state.' };
}

export function prepareRoundSubmission(
  snapshot: Snapshot, roundId: string | undefined, requestId: string, intent: RoundIntent,
): RoundSubmission | undefined {
  if (snapshot.status !== 'connected' || !snapshot.state || !roundId || snapshot.state.roundId !== roundId) return;
  const { state, seatId } = snapshot;
  const actions = getRoundActions(state, seatId, !snapshot.error);
  const match = [...actions.basic, ...actions.repair, ...actions.shutdown].find((action) => action.kind === intent.kind);
  if (!match?.intent || match.unavailable) return;
  if ('cooperationRequestId' in intent && (!('cooperationRequestId' in match.intent)
    || intent.cooperationRequestId !== match.intent.cooperationRequestId)) return;
  return {
    request: { scope: 'round', roundId, requestId, intent: match.intent },
    previousEligibleTick: seatId ? state.crew[seatId]?.actionEligibleTicks?.[intent.kind] : undefined,
  };
}
