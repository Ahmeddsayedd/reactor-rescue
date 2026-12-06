import type { PlayerRole, RoundPhase } from '../../shared/src/multiplayer.ts';

// Transport-free projection consumed by the production dispatcher and bot planner.
export type SynchronizedRoomState = {
  phase: RoundPhase;
  roundId?: string;
  crew: Map<string, { connected: boolean; isBot: boolean; role?: PlayerRole }>;
};
