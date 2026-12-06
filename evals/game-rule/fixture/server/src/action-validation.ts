import { PLAYER_ROLES, type PlayerRole } from '../../shared/src/multiplayer.ts';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function hasIdentityClaim(value: Record<string, unknown>) {
  return ['playerId', 'seatId', 'hostSeatId', 'sessionId', 'reconnectionToken', 'actorId', 'isBot', 'botOrigin']
    .some((key) => Object.hasOwn(value, key));
}

export function isPlayerRole(value: unknown): value is PlayerRole {
  return PLAYER_ROLES.some((role) => role === value);
}

export function isActionId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128;
}
