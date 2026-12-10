import { CloseCode, ErrorCode, MatchMakeError } from '@colyseus/sdk';
import {
  ADMISSION_UNAVAILABLE_MATCHMAKE_CODE, IDENTITY_CLAIM_MATCHMAKE_CODE, INVALID_CAPACITY_MATCHMAKE_CODE,
  PROTOCOL_INCOMPATIBLE_MATCHMAKE_CODE, ROOM_FULL_MATCHMAKE_CODE, type ConnectionErrorCode,
} from '../../shared/src/multiplayer.ts';

const messages: Record<ConnectionErrorCode, string> = {
  'rate-limited': 'Too many connection attempts. Wait a moment and try again.',
  'protocol-incompatible': 'This game version is out of date. Refresh the page and try again.',
  'invalid-room-code': 'This invite has an invalid room code. Ask the host for a new link.',
  'identity-claim-not-allowed': 'The server assigns your seat. Refresh the page and try again.',
  'room-unavailable': 'This room is unavailable. Ask the host for a new link.',
  'room-full': 'This room is full. Ask the host to free a seat or increase capacity.',
  'invalid-capacity': 'Choose a crew size of two, three, or four.',
  'admission-unavailable': 'This room is closed to new players. Ask the host when the lobby will reopen.',
  'network-unavailable': 'Could not reach the game server. Check your connection and try again.',
  'unexpected-server-error': 'The game could not complete the connection. Try again in a moment.',
};

export class ConnectionFailure extends Error {
  readonly errorCode: ConnectionErrorCode;

  constructor(code: ConnectionErrorCode, message = messages[code]) {
    super(message);
    this.errorCode = code;
  }
}

export function classifyConnectionCode(code: unknown): ConnectionErrorCode {
  switch (code) {
    case 429:
      return 'rate-limited';
    case PROTOCOL_INCOMPATIBLE_MATCHMAKE_CODE:
      return 'protocol-incompatible';
    case IDENTITY_CLAIM_MATCHMAKE_CODE:
      return 'identity-claim-not-allowed';
    case ROOM_FULL_MATCHMAKE_CODE:
      return 'room-full';
    case INVALID_CAPACITY_MATCHMAKE_CODE:
      return 'invalid-capacity';
    case ADMISSION_UNAVAILABLE_MATCHMAKE_CODE:
      return 'admission-unavailable';
    case 404:
    case 410:
    case ErrorCode.MATCHMAKE_INVALID_CRITERIA:
    case ErrorCode.MATCHMAKE_INVALID_ROOM_ID:
    case ErrorCode.MATCHMAKE_EXPIRED:
    case CloseCode.NORMAL_CLOSURE:
    case CloseCode.CONSENTED:
      return 'room-unavailable';
    case undefined:
    case 408:
    case 502:
    case 503:
    case 504:
    case CloseCode.GOING_AWAY:
    case CloseCode.NO_STATUS_RECEIVED:
    case CloseCode.ABNORMAL_CLOSURE:
    case CloseCode.SERVER_SHUTDOWN:
    case CloseCode.FAILED_TO_RECONNECT:
    case CloseCode.MAY_TRY_RECONNECT:
      return 'network-unavailable';
    default:
      return 'unexpected-server-error';
  }
}

export function describeConnectionFailure(error: unknown) {
  if (error instanceof ConnectionFailure) return { errorCode: error.errorCode, error: error.message };
  if (error instanceof MatchMakeError) {
    return connectionProblem(typeof error.code === 'string' ? 'network-unavailable' : classifyConnectionCode(error.code));
  }
  return connectionProblem('unexpected-server-error');
}

export function connectionProblem(errorCode: ConnectionErrorCode) {
  return { errorCode, error: messages[errorCode] };
}
