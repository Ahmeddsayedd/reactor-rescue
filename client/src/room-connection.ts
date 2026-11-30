import { Client, type Room } from '@colyseus/sdk';
import { useSyncExternalStore } from 'react';
import type { SynchronizedRoomState } from '../../server/src/room-state.ts';
import { DEFAULT_HTTP_PORT } from '../../shared/src/health.ts';
import { ACTION_MESSAGE, REACTOR_RESCUE_ROOM, type ActionRequest } from '../../shared/src/multiplayer.ts';
import { ROOM_CODE_PATH } from '../../shared/src/room-code.ts';

type RoomState = ReturnType<SynchronizedRoomState['toJSON']>;
type RoomSnapshot = Readonly<Omit<RoomState, 'crew'>> & {
  readonly crew: Readonly<Record<string, Readonly<RoomState['crew'][string]>>>;
};
type ConnectionSnapshot =
  | { readonly status: 'idle' | 'leaving' }
  | { readonly status: 'joining'; readonly roomId: string }
  | { readonly status: 'joining'; readonly roomCode: string }
  | { readonly status: 'creating' }
  | {
    readonly status: 'connected';
    readonly roomId: string;
    readonly state: RoomSnapshot | undefined;
    readonly error?: string;
  }
  | { readonly status: 'error'; readonly error: string };

const idle: ConnectionSnapshot = { status: 'idle' };
type ConnectionTarget = { roomId: string } | { roomCode: string } | 'create';

function defaultEndpoint() {
  return import.meta.env.VITE_COLYSEUS_ENDPOINT?.trim() || (import.meta.env.DEV
    ? `http://127.0.0.1:${DEFAULT_HTTP_PORT}`
    : globalThis.location.origin);
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

async function resolveInvite(client: Client, roomCode: string, signal: AbortSignal) {
  const { hostname, port, secure, pathname } = client.settings;
  const url = new URL(`${pathname}${ROOM_CODE_PATH}`, `${secure ? 'https' : 'http'}://${hostname}:${port}`);
  url.searchParams.set('code', roomCode);
  const response = await fetch(url, { signal });
  const result: { roomId?: string; error?: string } | null = await response.json().catch(() => null);
  if (response.ok && typeof result?.roomId === 'string') return result.roomId;
  switch (result?.error) {
    case 'invalid-room-code': throw new Error('This invite has an invalid room code.');
    case 'unknown-room-code': throw new Error('No room matches this invite. Ask the host for a new link.');
    case 'expired-room-code': throw new Error('This invite has expired. Ask the host for a new link.');
    default: throw new Error('Could not look up the invited room.');
  }
}

/** Owns one room. Mounting a React subscriber never initiates a join. */
export function createRoomConnection(endpoint?: string) {
  const listeners = new Set<() => void>();
  let snapshot: ConnectionSnapshot = idle;
  let active: { room: Room<unknown, SynchronizedRoomState>; detach: () => void } | undefined;
  let pending: { key: string; result: Promise<boolean>; abort: AbortController } | undefined;
  let leaving: Promise<void> | undefined;

  function publish(next: ConnectionSnapshot) {
    snapshot = next;
    for (const listener of [...listeners]) {
      if (listeners.has(listener)) listener();
    }
  }

  function attach(room: Room<unknown, SynchronizedRoomState>) {
    const onState = (state: SynchronizedRoomState) => {
      if (active?.room === room && snapshot.status === 'connected') {
        publish({ ...snapshot, state: state.toJSON() });
      }
    };
    const onError = (_code: number, message?: string) => {
      if (active?.room === room && snapshot.status === 'connected') {
        publish({ ...snapshot, error: message || 'The room reported an error.' });
      }
    };
    const onLeave = (_code: number, reason?: string) => {
      if (active?.room !== room) return;
      active.detach();
      active = undefined;
      publish({ status: 'error', error: reason || 'The room connection closed.' });
    };
    active = { room, detach: () => {
      room.onStateChange.remove(onState);
      room.onError.remove(onError);
      room.onLeave.remove(onLeave);
    } };
    room.onStateChange(onState);
    room.onError(onError);
    room.onLeave(onLeave);
    publish({ status: 'connected', roomId: room.roomId, state: room.state?.toJSON() });
  }

  function connect(target: ConnectionTarget): Promise<boolean> {
    if (leaving) return Promise.resolve(false);
    if (active) {
      return Promise.resolve(target !== 'create' && ('roomId' in target
        ? active.room.roomId === target.roomId
        : active.room.state?.roomCode === target.roomCode));
    }
    const key = target === 'create' ? target : 'roomId' in target ? `id:${target.roomId}` : `code:${target.roomCode}`;
    if (pending) return pending.key === key ? pending.result : Promise.resolve(false);

    const abort = new AbortController();
    const result = Promise.resolve().then(async () => {
      let room: Room<unknown, SynchronizedRoomState> | undefined;
      try {
        if (leaving) return false;
        const client = new Client(endpoint ?? defaultEndpoint());
        if (target === 'create') {
          room = await client.create<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
        } else {
          const roomId = 'roomId' in target ? target.roomId : await resolveInvite(client, target.roomCode, abort.signal);
          if (leaving) return false;
          room = await client.joinById<SynchronizedRoomState>(roomId);
        }
        room.reconnection.enabled = false;
        if (leaving) {
          await room.leave();
          return false;
        }
        if (!room.connection.isOpen) throw new Error('The room closed during connection.');
        attach(room);
        return true;
      } catch (error) {
        if (room && active?.room === room) {
          active.detach();
          active = undefined;
        }
        if (room?.connection.isOpen) room.connection.close();
        if (!leaving || room) {
          publish({ status: 'error', error: errorMessage(error, 'Could not connect to the room.') });
        }
        return false;
      } finally {
        pending = undefined;
      }
    });
    pending = { key, result, abort };
    publish(target === 'create' ? { status: 'creating' } : { status: 'joining', ...target });
    return result;
  }

  function leave(): Promise<void> {
    if (leaving) return leaving;
    if (!active && !pending) {
      if (snapshot !== idle) publish(idle);
      return Promise.resolve();
    }
    const connection = active;
    const attempt = pending;
    attempt?.abort.abort();
    active = undefined;
    connection?.detach();
    leaving = Promise.resolve().then(async () => {
      try {
        if (connection) await connection.room.leave();
        if (attempt) await attempt.result;
        if (snapshot.status === 'leaving') publish(idle);
      } catch (error) {
        if (connection?.room.connection.isOpen) connection.room.connection.close();
        publish({ status: 'error', error: errorMessage(error, 'Could not leave the room.') });
      } finally {
        leaving = undefined;
      }
    });
    publish({ status: 'leaving' });
    return leaving;
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      if (!listeners.delete(listener) || listeners.size) return;
      // React can immediately resubscribe during a Strict Mode effect replay.
      queueMicrotask(() => { if (!listeners.size) void leave(); });
    };
  }

  function sendAction(request: ActionRequest) {
    if (!active?.room.connection.isOpen) return false;
    active.room.send(ACTION_MESSAGE, request);
    return true;
  }

  return {
    getSnapshot: () => snapshot,
    subscribe,
    join: (roomId: string) => connect({ roomId }),
    joinByCode: (roomCode: string) => connect({ roomCode }),
    create: () => connect('create'),
    leave,
    sendAction,
  };
}

export function useRoomConnection(connection: ReturnType<typeof createRoomConnection>) {
  return useSyncExternalStore(connection.subscribe, connection.getSnapshot, connection.getSnapshot);
}
