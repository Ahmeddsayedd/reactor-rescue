export const PLAYER_ROLES = ['engineer', 'operator', 'technician', 'commander'] as const;
export type PlayerRole = typeof PLAYER_ROLES[number];
export type CrewSize = 2 | 3 | 4;
export const DEFAULT_CREW_SIZE: CrewSize = 4;
export const ACTION_MESSAGE = 'action';
export const ACTION_ACKNOWLEDGEMENT_MESSAGE = 'action-acknowledgement';
export const YOUR_SEAT_MESSAGE = 'your-seat';
export const ACTION_GENERATION_MESSAGE = 'action-generation';
export const REACTOR_RESCUE_ROOM = 'reactor-rescue';
export const MULTIPLAYER_PROTOCOL_VERSION = 11;
export const DISCONNECTED_SEAT_GRACE_MS = 30_000;
export const RECONNECT_SUBPROTOCOL = 'reactor-rescue.reconnect';
export type BotSeatOrigin = 'lobby' | 'launch-fill' | 'takeover';

export type StationIncidentKind = 'cooling-malfunction' | 'power-fluctuation' | 'structural-instability';

// Colyseus propagates the numeric code through HTTP matchmaking to the SDK.
export const PROTOCOL_INCOMPATIBLE_MATCHMAKE_CODE = 409;
export const IDENTITY_CLAIM_MATCHMAKE_CODE = 422;
export const ROOM_FULL_MATCHMAKE_CODE = 460;
export const INVALID_CAPACITY_MATCHMAKE_CODE = 461;
export const ADMISSION_UNAVAILABLE_MATCHMAKE_CODE = 462;

export type ConnectionErrorCode =
  | 'rate-limited'
  | 'protocol-incompatible'
  | 'invalid-room-code'
  | 'identity-claim-not-allowed'
  | 'room-unavailable'
  | 'room-full'
  | 'invalid-capacity'
  | 'admission-unavailable'
  | 'network-unavailable'
  | 'unexpected-server-error';

/** Client-generated key. The server deduplicates round actions per seat and round. */
export type ActionRequestId = string;
export type RoundId = string;
/** Server-issued ID of a pending cooperative action, distinct from the sender's action ID. */
export type CooperationRequestId = string;

export type LobbyIntent =
  | { kind: 'set-display-name'; displayName: string }
  | { kind: 'set-crew-size'; crewSize: CrewSize }
  | { kind: 'select-role'; role: PlayerRole }
  | { kind: 'set-ready'; ready: boolean }
  | { kind: 'add-bot' }
  | { kind: 'remove-bot'; botSeatId: string }
  | { kind: 'launch-round' }
  | { kind: 'replay'; roundId: RoundId };

export type RoundIntent =
  | { kind: 'cool' }
  | { kind: 'route-power' }
  | { kind: 'repair' }
  | { kind: 'request-coordinated-repair' }
  | { kind: 'confirm-coordinated-repair'; cooperationRequestId: CooperationRequestId }
  | { kind: 'arm-emergency-shutdown' }
  | { kind: 'confirm-emergency-shutdown'; cooperationRequestId: CooperationRequestId };

type LobbyRequestIdentity = { scope: 'lobby'; requestId: ActionRequestId };
type RoundRequestIdentity = { scope: 'round'; requestId: ActionRequestId; roundId: RoundId };

/** Intent submitted by the browser or constructed by the bot scheduler. */
export type ActionRequest =
  | (LobbyRequestIdentity & { intent: LobbyIntent })
  | (RoundRequestIdentity & { intent: RoundIntent });

/** The browser binds each round intent to its current server-issued connection generation. */
export type HumanActionRequest = Extract<ActionRequest, { scope: 'lobby' }>
  | (Extract<ActionRequest, { scope: 'round' }> & { actionGeneration: string });

export const ACTION_REJECTION_CODES = [
  'rate-limited',
  'invalid-payload',
  'wrong-phase',
  'wrong-round',
  'request-id-conflict',
  'action-history-full',
  'seat-not-eligible',
  'host-required',
  'room-full',
  'capacity-below-occupancy',
  'bot-not-found',
  'role-required',
  'role-unavailable',
  'lobby-not-ready',
  'on-cooldown',
  'insufficient-energy',
  'repair-request-already-open',
  'repair-request-not-active',
  'same-seat',
  'cooperation-already-complete',
  'shutdown-temperature-too-low',
  'shutdown-request-already-open',
  'shutdown-request-not-active',
  'shutdown-already-used',
  'invalid-display-name',
  'display-name-too-long',
  'identity-claim-not-allowed',
  'invalid-capacity',
  'invalid-role',
] as const;
export type ActionRejectionCode = typeof ACTION_REJECTION_CODES[number];

/** Echoes request identity so clients can correlate replies and recognize stale rounds. */
export type ActionAcknowledgement = (LobbyRequestIdentity | RoundRequestIdentity) & (
  | { result: 'accepted' }
  | { result: 'rejected'; code: ActionRejectionCode }
);

export type RoundOutcome =
  | { result: 'victory'; reason: 'stabilized' }
  | { result: 'defeat'; reason: 'meltdown' | 'system-failure' | 'unstable-reactor' | 'cooperation-incomplete' };

export type ReactorEvent =
  | { kind: 'round-started' | 'critical-exposure-started' | 'critical-exposure-cleared' }
  | { kind: 'incident-started' | 'incident-ended'; incident: StationIncidentKind; expirationTick: number }
  | {
    kind: 'request-opened' | 'request-expired' | 'request-completed';
    requestType: 'coordinated-repair' | 'emergency-shutdown';
    cooperationRequestId: CooperationRequestId;
    requestingSeatId: string;
    lastEligibleTick: number;
  }
  | { kind: 'round-ended'; outcome: RoundOutcome['result']; outcomeReason: RoundOutcome['reason'] };

export type RoundCrewMember = Readonly<{
  seatId: string;
  playerId?: string;
  displayName: string;
  role?: PlayerRole;
  isBot: boolean;
}>;

export type TeamScoreBreakdown = Readonly<{
  survival: number;
  integrity: number;
  energy: number;
  stability: number;
  cooperation: number;
  victory: number;
}>;

export type RoundSummary = Readonly<{
  roundId: RoundId;
  outcome: Readonly<RoundOutcome>;
  elapsedTicks: number;
  finalResources: Readonly<{ temperature: number; energy: number; integrity: number }>;
  cooperationComplete: boolean;
  finalScore: number;
  scoreBreakdown: TeamScoreBreakdown;
  crew: readonly RoundCrewMember[];
}>;

/** Server-owned round lifecycle. Launch and replay are transitions between phases. */
export type RoundState =
  | { phase: 'lobby' }
  | { phase: 'active'; roundId: RoundId }
  | { phase: 'ended'; roundId: RoundId; outcome: RoundOutcome }
  | { phase: 'summary'; roundId: RoundId; summary: RoundSummary };
export type RoundPhase = RoundState['phase'];
