import { Client, type Room } from '@colyseus/sdk';
import { useSyncExternalStore } from 'react';
import type { SynchronizedRoomState } from '../../server/src/room-state.ts';
import { DEFAULT_HTTP_PORT } from '../../shared/src/health.ts';
import { ACTION_MESSAGE, type ActionRequest } from '../../shared/src/multiplayer.ts';

type RoomState = ReturnType<SynchronizedRoomState['toJSON']>;
type RoomSnapshot = Readonly<Omit<RoomState, 'crew'>> & {
  readonly crew: Readonly<Record<string, Readonly<RoomState['crew'][string]>>>;
};
type ConnectionSnapshot =
  | { readonly status: 'idle' | 'leaving' }
  | { readonly status: 'joining'; readonly roomId: string }
  | {
    readonly status: 'connected';
    readonly roomId: string;
    readonly state: RoomSnapshot | undefined;
    readonly error?: string;
  }
  | { readonly status: 'error'; readonly error: string };

const idle: ConnectionSnapshot = { status: 'idle' };

function defaultEndpoint() {
  return import.meta.env.VITE_COLYSEUS_ENDPOINT?.trim() || (import.meta.env.DEV
    ? `http://127.0.0.1:${DEFAULT_HTTP_PORT}`
    : globalThis.location.origin);
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** Owns one room. Mounting a React subscriber never initiates a join. */
export function createRoomConnection(endpoint?: string) {
  const listeners = new Set<() => void>();
  let snapshot: ConnectionSnapshot = idle;
  let active: { room: Room<unknown, SynchronizedRoomState>; detach: () => void } | undefined;
  let pending: { roomId: string; result: Promise<boolean> } | undefined;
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

  function join(roomId: string): Promise<boolean> {
    if (leaving) return Promise.resolve(false);
    if (active) return Promise.resolve(active.room.roomId === roomId);
    if (pending) return pending.roomId === roomId ? pending.result : Promise.resolve(false);

    const result = Promise.resolve().then(async () => {
      let room: Room<unknown, SynchronizedRoomState> | undefined;
      try {
        if (leaving) return false;
        room = await new Client(endpoint ?? defaultEndpoint()).joinById<SynchronizedRoomState>(roomId);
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
    pending = { roomId, result };
    publish({ status: 'joining', roomId });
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

  return { getSnapshot: () => snapshot, subscribe, join, leave, sendAction };
}

export function useRoomConnection(connection: ReturnType<typeof createRoomConnection>) {
  return useSyncExternalStore(connection.subscribe, connection.getSnapshot, connection.getSnapshot);
}
