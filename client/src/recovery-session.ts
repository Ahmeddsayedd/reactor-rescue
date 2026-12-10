import { MULTIPLAYER_PROTOCOL_VERSION } from '../../shared/src/multiplayer.ts';

const routingId = /^[a-zA-Z0-9_-]{1,64}$/;
const credential = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const key = 'reactor-rescue:recovery:v1';
export type RecoverySession = [processId: string, roomId: string, sessionId: string, token: string];
export type SessionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function isRecoverySession(value: unknown): value is RecoverySession {
  return Array.isArray(value) && value.length === 4 && value.every((part) => typeof part === 'string')
    && value.slice(0, 3).every((part) => routingId.test(part)) && credential.test(value[3] ?? '');
}

export function recoveryStore(endpoint: string, storage: () => SessionStorage | undefined) {
  const scope = JSON.stringify([MULTIPLAYER_PROTOCOL_VERSION, endpoint]) + '\n';
  function clear() {
    try { storage()?.removeItem(key); } catch { /* Storage can be blocked. */ }
  }
  return {
    clear,
    read(): RecoverySession | undefined {
      try {
        const raw = storage()?.getItem(key);
        if (raw == null) return;
        const value: unknown = raw.startsWith(scope) && raw.length <= scope.length + 256
          ? JSON.parse(raw.slice(scope.length)) : undefined;
        if (isRecoverySession(value)) return value;
      } catch { /* Invalid JSON or unavailable storage. */ }
      clear();
    },
    save(room: { roomId: string; sessionId: string; reconnectionToken: string; connection: { url?: string } }) {
      try {
        const route = new URL(room.connection.url ?? '').pathname.split('/');
        const [roomId, token, extra] = room.reconnectionToken.split(':');
        const value = [route.at(-2), roomId, room.sessionId, token];
        if (roomId === room.roomId && roomId === route.at(-1) && extra === undefined && isRecoverySession(value)) {
          storage()?.setItem(key, scope + JSON.stringify(value));
        }
      } catch { /* Recovery is optional when storage is unavailable. */ }
    },
  };
}
