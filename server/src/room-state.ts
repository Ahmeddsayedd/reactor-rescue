import { schema, t, type SchemaType } from '@colyseus/schema';
import {
  DEFAULT_CREW_SIZE, type BotSeatOrigin, type CooperationRequestId, type CrewSize, type PlayerRole, type RoundId, type RoundPhase,
  type ReactorEvent, type RoundOutcome, type RoundSummary, type StationIncidentKind,
} from '../../shared/src/multiplayer.ts';
import { initialReactorReadings } from './reactor-simulation.ts';

export const CrewSeatState = schema({
  displayName: t.string().default(''),
  role: t.string<PlayerRole>().optional(),
  ready: t.boolean().default(false),
  connected: t.boolean().default(false),
  isBot: t.boolean().default(false),
  playerId: t.string().optional(),
  joinOrder: t.uint32().optional(),
  botOrigin: t.string<BotSeatOrigin>().optional(),
  actionEligibleTicks: t.map('uint16'),
}, 'CrewSeatState');

export const CooperationRequestState = schema({
  id: t.string<CooperationRequestId>().default(''),
  requestingSeatId: t.string().default(''),
  lastEligibleTick: t.uint16().default(0),
}, 'CooperationRequestState');

export const ReactorEventState = schema({
  sequence: t.uint16().default(0),
  tick: t.uint16().default(0),
  kind: t.string<ReactorEvent['kind']>().default('round-started'),
  incident: t.string<StationIncidentKind>().optional(),
  expirationTick: t.uint16().optional(),
  requestType: t.string<Extract<ReactorEvent, { requestType: string }>['requestType']>().optional(),
  cooperationRequestId: t.string<CooperationRequestId>().optional(),
  requestingSeatId: t.string().optional(),
  lastEligibleTick: t.uint16().optional(),
  outcome: t.string<RoundOutcome['result']>().optional(),
  outcomeReason: t.string<RoundOutcome['reason']>().optional(),
}, 'ReactorEventState');

const SummaryOutcomeState = schema({
  result: t.string<RoundOutcome['result']>(),
  reason: t.string<RoundOutcome['reason']>(),
}, 'SummaryOutcomeState');

const SummaryResourcesState = schema({
  temperature: t.uint8(),
  energy: t.uint8(),
  integrity: t.uint8(),
}, 'SummaryResourcesState');

const SummaryScoreState = schema({
  survival: t.uint16(),
  integrity: t.uint16(),
  energy: t.uint16(),
  stability: t.uint16(),
  cooperation: t.uint16(),
  victory: t.uint16(),
}, 'SummaryScoreState');

const SummaryCrewMemberState = schema({
  seatId: t.string(),
  playerId: t.string().optional(),
  displayName: t.string(),
  role: t.string<PlayerRole>().optional(),
  isBot: t.boolean(),
}, 'SummaryCrewMemberState');

const RoundSummaryState = schema({
  roundId: t.string<RoundId>(),
  outcome: t.ref(SummaryOutcomeState),
  elapsedTicks: t.uint16(),
  finalResources: t.ref(SummaryResourcesState),
  cooperationComplete: t.boolean(),
  finalScore: t.uint16(),
  scoreBreakdown: t.ref(SummaryScoreState),
  crew: t.array(SummaryCrewMemberState),
}, 'RoundSummaryState');

export function createRoundSummaryState({ outcome, finalResources, scoreBreakdown, crew, ...summary }: RoundSummary) {
  const state = new RoundSummaryState({
    ...summary,
    outcome: new SummaryOutcomeState(outcome),
    finalResources: new SummaryResourcesState(finalResources),
    scoreBreakdown: new SummaryScoreState(scoreBreakdown),
  });
  state.crew.push(...crew.map((seat) => new SummaryCrewMemberState(seat)));
  return state;
}

/** Public state written by the server. Roster keys identify seats, not sessions. */
export const SynchronizedRoomState = schema({
  crew: t.map(CrewSeatState),
  roomCode: t.string().optional(),
  phase: t.string<RoundPhase>().default('lobby'),
  roundId: t.string<RoundId>().optional(),
  temperature: t.uint8().default(initialReactorReadings.temperature),
  energy: t.uint8().default(initialReactorReadings.energy),
  integrity: t.uint8().default(initialReactorReadings.integrity),
  elapsedTicks: t.uint16().default(initialReactorReadings.elapsedTicks),
  durationTicks: t.uint16().default(initialReactorReadings.durationTicks),
  crewSize: t.uint8<CrewSize>().default(DEFAULT_CREW_SIZE),
  hostSeatId: t.string().optional(),
  lobbyReady: t.boolean().default(false),
  cooperationComplete: t.boolean().default(false),
  coordinatedRepairRequest: t.ref(CooperationRequestState).optional(),
  emergencyShutdownUsed: t.boolean().default(false),
  emergencyShutdownRequest: t.ref(CooperationRequestState).optional(),
  activeIncident: t.string<StationIncidentKind>().optional(),
  incidentExpirationTick: t.uint16().optional(),
  outcome: t.string<RoundOutcome['result']>().optional(),
  outcomeReason: t.string<RoundOutcome['reason']>().optional(),
  criticalExposureTicks: t.uint16().default(0),
  reactorEvents: t.array(ReactorEventState),
  finalScore: t.uint16().optional(),
  roundSummary: t.ref(RoundSummaryState).optional(),
}, 'SynchronizedRoomState');
export type SynchronizedRoomState = SchemaType<typeof SynchronizedRoomState>;
