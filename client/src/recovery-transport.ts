import { CloseCode, ErrorCode, Room, type Client } from '@colyseus/sdk';
import type { SynchronizedRoomState } from '../../server/src/room-state.ts';
import { REACTOR_RESCUE_ROOM, RECONNECT_SUBPROTOCOL } from '../../shared/src/multiplayer.ts';
import type { RecoverySession } from './recovery-session.ts';
import { ConnectionFailure } from './connection-errors.ts';

type GameRoom = Room<unknown, SynchronizedRoomState>;

export function offerCredential(connection: GameRoom['connection'], token: string, connect: () => void) {
  const { transport } = connection;
  if (!('protocols' in transport)) throw new Error('Recovery requires WebSocket transport');
  transport.protocols = [RECONNECT_SUBPROTOCOL, `${RECONNECT_SUBPROTOCOL}.${token}`];
  try { connect(); } finally { transport.protocols = undefined; }
}

class RecoveryRoom extends Room<unknown, SynchronizedRoomState> {
  open(url: URL, token: string, signal: AbortSignal): Promise<GameRoom> {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        signal.removeEventListener('abort', fail);
        this.onError.remove(onError);
        this.onJoin.remove(onJoin);
      };
      const fail = () => onError(undefined);
      const onError = (code: number | undefined) => {
        cleanup();
        try { this.connection?.close(); } catch { /* The socket may not have been constructed. */ }
        reject(isReservationUnavailable(code) ? reservationUnavailable : undefined);
      };
      const onJoin = () => {
        cleanup();
        resolve(this);
      };
      const timeout = setTimeout(fail, 4_000);
      signal.addEventListener('abort', fail, { once: true });
      this.onError(onError);
      this.onJoin(onJoin);
      // SDK 0.18 creates and opens the Connection within Room.connect. Hook the
      // assignment on this instance so its first WebSocket offers the credential.
      Object.defineProperty(this, 'connection', {
        configurable: true,
        set: (connection: GameRoom['connection']) => {
          Object.defineProperty(this, 'connection', { configurable: true, writable: true, value: connection });
          const connect = connection.connect.bind(connection);
          connection.connect = (endpoint, options) => {
            connection.connect = connect;
            offerCredential(connection, token, () => connect(endpoint, options));
          };
        },
      });
      try { this.connect(url.href, { protocol: 'ws' }); } catch { fail(); }
    });
  }
}

const reservationUnavailable = Symbol();

export function isReservationUnavailable(code: number | undefined) {
  return code === ErrorCode.MATCHMAKE_EXPIRED || code === CloseCode.FAILED_TO_RECONNECT;
}

export async function recoverRoom(client: Client, session: RecoverySession, signal: AbortSignal) {
  const [processId, roomId, sessionId, token] = session;
  const { secure, hostname, port, pathname, searchParams } = client.settings;
  const url = new URL(`${secure ? 'wss' : 'ws'}://${hostname}:${port}${pathname}/${processId}/${roomId}`);
  url.search = searchParams ?? '';
  url.searchParams.set('sessionId', sessionId);
  // The new document can reach the server before it processes the old close.
  for (const delay of [0, 150, 500, 1000]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (signal.aborted) break;
    const room = new RecoveryRoom(REACTOR_RESCUE_ROOM);
    room.roomId = roomId;
    room.sessionId = sessionId;
    try {
      return await room.open(url, token, signal);
    } catch (error) {
      if (error !== reservationUnavailable) throw new ConnectionFailure('network-unavailable');
    }
  }
  throw new ConnectionFailure('room-unavailable');
}

export function dropForNavigation(room: GameRoom) {
  room.reconnection.enabled = false;
  if (room.connection.isOpen) room.connection.close(CloseCode.NORMAL_CLOSURE);
}
