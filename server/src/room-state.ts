import { schema, t, type SchemaType } from '@colyseus/schema';
import { DEFAULT_CREW_SIZE, type CrewSize, type PlayerRole, type RoundId, type RoundPhase } from '../../shared/src/multiplayer.ts';
import { initialReactorReadings } from './reactor-simulation.ts';

export const CrewSeatState = schema({
  displayName: t.string().default(''),
  role: t.string<PlayerRole>().optional(),
  ready: t.boolean().default(false),
  connected: t.boolean().default(false),
  isBot: t.boolean().default(false),
  playerId: t.string().optional(),
  joinOrder: t.uint32().optional(),
}, 'CrewSeatState');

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
}, 'SynchronizedRoomState');
export type SynchronizedRoomState = SchemaType<typeof SynchronizedRoomState>;
