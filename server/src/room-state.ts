import { schema, t, type SchemaType } from '@colyseus/schema';
import type { PlayerRole, RoundId, RoundPhase } from '../../shared/src/multiplayer.ts';

export const CrewSeatState = schema({
  displayName: t.string().default(''),
  role: t.string<PlayerRole>().optional(),
  ready: t.boolean().default(false),
  connected: t.boolean().default(false),
  isBot: t.boolean().default(false),
  playerId: t.string().optional(),
}, 'CrewSeatState');

/** Public state written by the server. Roster keys identify seats, not sessions. */
export const SynchronizedRoomState = schema({
  crew: t.map(CrewSeatState),
  roomCode: t.string().optional(),
  phase: t.string<RoundPhase>().default('lobby'),
  roundId: t.string<RoundId>().optional(),
  temperature: t.uint8().default(40),
  energy: t.uint8().default(70),
  integrity: t.uint8().default(90),
  elapsedTicks: t.uint16().default(0),
  durationTicks: t.uint16().default(180),
}, 'SynchronizedRoomState');
export type SynchronizedRoomState = SchemaType<typeof SynchronizedRoomState>;
