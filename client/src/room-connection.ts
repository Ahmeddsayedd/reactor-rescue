import { Client, CloseCode, type Room } from '@colyseus/sdk';
import { useSyncExternalStore } from 'react';
import type { SynchronizedRoomState } from '../../server/src/room-state.ts';
import { DEFAULT_HTTP_PORT } from '../../shared/src/health.ts';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ACTION_GENERATION_MESSAGE, ACTION_MESSAGE, MULTIPLAYER_PROTOCOL_VERSION, REACTOR_RESCUE_ROOM,
  YOUR_SEAT_MESSAGE,
  type ActionAcknowledgement, type ActionRequest, type ConnectionErrorCode, type CrewSize, type HumanActionRequest,
} from '../../shared/src/multiplayer.ts';
import { ROOM_CODE_PATH } from '../../shared/src/room-code.ts';
import { classifyConnectionCode, ConnectionFailure, connectionProblem, describeConnectionFailure } from './connection-errors.ts';
import { recoveryStore, type RecoverySession, type SessionStorage } from './recovery-session.ts';
import { dropForNavigation, isReservationUnavailable, offerCredential, recoverRoom } from './recovery-transport.ts';

type RoomState = ReturnType<SynchronizedRoomState['toJSON']>;
export type RoomSnapshot = Readonly<Omit<RoomState, 'crew'>> & {
  readonly crew: Readonly<Record<string, Readonly<RoomState['crew'][string]>>>;
  readonly orderedSeatIds: readonly string[];
};
type ConnectionSnapshot =
  | { readonly status: 'idle' | 'leaving' }
  | { readonly status: 'joining'; readonly roomId: string }
  | { readonly status: 'joining'; readonly roomCode: string }
  | { readonly status: 'creating' | 'restoring' }
  | { readonly status: 'reconnecting'; readonly lastState?: RoomSnapshot; readonly seatId?: string }
  | { readonly status: 'unavailable'; readonly reason: 'reservation-unavailable' | 'connection-lost' }
  | {
    readonly status: 'connected';
    readonly roomId: string;
    readonly seatId?: string;
    readonly state: RoomSnapshot | undefined;
    readonly restored?: true;
    readonly actionGeneration?: string;
    readonly lastActionAcknowledgement?: Readonly<ActionAcknowledgement>;
    readonly error?: string;
    readonly errorCode?: ConnectionErrorCode;
  }
  | { readonly status: 'error'; readonly error: string; readonly errorCode: ConnectionErrorCode };

const idle: ConnectionSnapshot = { status: 'idle' };
type ConnectionTarget = { roomId: string } | { roomCode: string } | { create: true; crewSize?: CrewSize }
  | { recovery: RecoverySession };

function roomSnapshot(state: SynchronizedRoomState): RoomSnapshot {
  const snapshot = state.toJSON();
  const crew = snapshot.crew ?? {};
  const orderedSeatIds = Object.keys(crew).sort((left, right) => {
    const leftOrder = crew[left]?.joinOrder ?? Number.MAX_SAFE_INTEGER;
    const rightOrder = crew[right]?.joinOrder ?? Number.MAX_SAFE_INTEGER;
    return leftOrder - rightOrder || (left < right ? -1 : left > right ? 1 : 0);
  });
  return { ...snapshot, crew, orderedSeatIds };
}

function defaultEndpoint() {
  return import.meta.env.VITE_COLYSEUS_ENDPOINT?.trim() || (import.meta.env.DEV
    ? `http://127.0.0.1:${DEFAULT_HTTP_PORT}`
    : globalThis.location.origin);
}

async function resolveInvite(client: Client, roomCode: string, signal: AbortSignal) {
  const { hostname, port, secure, pathname } = client.settings;
  const url = new URL(`${pathname}${ROOM_CODE_PATH}`, `${secure ? 'https' : 'http'}://${hostname}:${port}`);
  url.searchParams.set('code', roomCode);
  const response = await fetch(url, { signal }).catch(() => { throw new ConnectionFailure('network-unavailable'); });
  const result: { roomId?: string; error?: string } | null = await response.json().catch(() => null);
  if (response.ok && typeof result?.roomId === 'string') return result.roomId;
  switch (result?.error) {
    case 'invalid-room-code': throw new ConnectionFailure('invalid-room-code');
    case 'unknown-room-code': throw new ConnectionFailure('room-unavailable', 'No room matches this invite. Ask the host for a new link.');
    case 'expired-room-code': throw new ConnectionFailure('room-unavailable', 'This invite has expired. Ask the host for a new link.');
    default: throw new ConnectionFailure(classifyConnectionCode(response.status));
  }
}

/** Owns one room. Mounting a React subscriber never initiates a join. */
export function createRoomConnection(
  endpoint?: string, storage: () => SessionStorage | undefined = () => globalThis.window?.sessionStorage,
) {
  const listeners = new Set<() => void>();
  let snapshot: ConnectionSnapshot = idle;
  let active: {
    room: Room<unknown, SynchronizedRoomState>;
    recovering: boolean;
    lastRoundRequest?: Extract<ActionRequest, { scope: 'round' }>;
    detach: () => void;
  } | undefined;
  let pending: { key: string; result: Promise<boolean>; abort: AbortController } | undefined;
  let leaving: Promise<void> | undefined;
  let navigating = false;
  const savedSession = () => recoveryStore(endpoint ?? defaultEndpoint(), storage);

  function publish(next: ConnectionSnapshot) {
    snapshot = next;
    for (const listener of [...listeners]) {
      if (listeners.has(listener)) listener();
    }
  }

  function attach(room: Room<unknown, SynchronizedRoomState>, restoring: boolean) {
    let recoveredState: RoomSnapshot | undefined;
    let recoveredSeatId: string | undefined;
    let actionGeneration: string | undefined;
    let reservationRejected = false;
    function finishRecovery() {
      if (!active || active.room !== room || !recoveredState || !recoveredSeatId || !actionGeneration) return;
      const seat = recoveredState.crew[recoveredSeatId];
      if (!room.connection.isOpen || !seat?.connected || seat.isBot) return;
      active.recovering = false;
      reservationRejected = false;
      publish({
        status: 'connected', roomId: room.roomId, seatId: recoveredSeatId, state: recoveredState,
        restored: true, actionGeneration,
      });
    }

    const onState = (state: SynchronizedRoomState) => {
      if (active?.room !== room) return;
      if (active.recovering) {
        recoveredState = roomSnapshot(state);
        finishRecovery();
      } else if (snapshot.status === 'connected') {
        const nextState = roomSnapshot(state);
        const obsolete = nextState.phase !== 'active' || nextState.roundId !== snapshot.state?.roundId;
        if (obsolete) active.lastRoundRequest = undefined;
        publish({
          ...snapshot,
          state: nextState,
          lastActionAcknowledgement: obsolete && snapshot.lastActionAcknowledgement?.scope === 'round'
            ? undefined : snapshot.lastActionAcknowledgement,
        });
      }
    };
    const onDrop = () => {
      if (active?.room !== room) return;
      active.recovering = true;
      active.lastRoundRequest = undefined;
      actionGeneration = undefined;
      recoveredState = undefined;
      recoveredSeatId = undefined;
      if (snapshot.status === 'connected') {
        publish({ status: 'reconnecting', lastState: snapshot.state, seatId: snapshot.seatId });
      } else if (snapshot.status === 'restoring') {
        publish({ status: 'reconnecting' });
      }
    };
    const onReconnect = () => {
      // The SDK assigns the rotated credential after firing onReconnect.
      queueMicrotask(() => { if (active?.room === room) savedSession().save(room); });
    };
    const onError = (code: number) => {
      if (active?.room !== room) return;
      if (active.recovering) {
        reservationRejected ||= isReservationUnavailable(code);
      } else if (snapshot.status === 'connected') {
        publish({ ...snapshot, ...connectionProblem(classifyConnectionCode(code)) });
      }
    };
    const onLeave = () => {
      if (active?.room !== room) return;
      active.detach();
      active = undefined;
      savedSession().clear();
      publish({ status: 'unavailable', reason: reservationRejected ? 'reservation-unavailable' : 'connection-lost' });
    };
    const removeAcknowledgement = room.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (acknowledgement) => {
      if (active?.room === room && snapshot.status === 'connected') {
        const request = active.lastRoundRequest;
        if (acknowledgement.scope === 'round'
          && (request?.requestId !== acknowledgement.requestId || request.roundId !== acknowledgement.roundId)) return;
        publish({ ...snapshot, lastActionAcknowledgement: acknowledgement });
      }
    });
    const removeActionGeneration = room.onMessage<string>(ACTION_GENERATION_MESSAGE, (generation) => {
      if (active?.room !== room) return;
      actionGeneration = generation;
      if (active.recovering) finishRecovery();
      else if (snapshot.status === 'connected') publish({ ...snapshot, actionGeneration });
    });
    const removeSeatIdentity = room.onMessage<string>(YOUR_SEAT_MESSAGE, (seatId) => {
      if (active?.room !== room) return;
      if (active.recovering) {
        recoveredSeatId = seatId;
        finishRecovery();
      } else if (snapshot.status === 'connected' && snapshot.seatId !== seatId) {
        publish({ ...snapshot, seatId });
      }
    });
    active = { room, recovering: restoring, detach: () => {
      removeAcknowledgement();
      removeActionGeneration();
      removeSeatIdentity();
      room.onStateChange.remove(onState);
      room.onError.remove(onError);
      room.onLeave.remove(onLeave);
      room.onDrop.remove(onDrop);
      room.onReconnect.remove(onReconnect);
    } };
    room.onStateChange(onState);
    room.onError(onError);
    room.onLeave(onLeave);
    room.onDrop(onDrop);
    room.onReconnect(onReconnect);
    savedSession().save(room);
    if (!restoring) publish({ status: 'connected', roomId: room.roomId, state: room.state && roomSnapshot(room.state) });
  }

  function connect(target: ConnectionTarget): Promise<boolean> {
    if (leaving || navigating) return Promise.resolve(false);
    if (active) {
      return Promise.resolve(!('create' in target) && !('recovery' in target) && ('roomId' in target
        ? active.room.roomId === target.roomId
        : active.room.state?.roomCode === target.roomCode));
    }
    const key = 'recovery' in target ? 'restore' : 'create' in target ? `create:${target.crewSize ?? ''}`
      : 'roomId' in target ? `id:${target.roomId}` : `code:${target.roomCode}`;
    if (pending) return pending.key === key ? pending.result : Promise.resolve(false);

    const abort = new AbortController();
    const result = Promise.resolve().then(async () => {
      let room: Room<unknown, SynchronizedRoomState> | undefined;
      try {
        if (leaving || navigating) return false;
        const client = new Client(endpoint ?? defaultEndpoint());
        const options = { protocolVersion: MULTIPLAYER_PROTOCOL_VERSION, includeSeatId: true };
        if ('recovery' in target) {
          room = await recoverRoom(client, target.recovery, abort.signal);
        } else if ('create' in target) {
          room = await client.create<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, { ...options, crewSize: target.crewSize });
        } else {
          const roomId = 'roomId' in target ? target.roomId : await resolveInvite(client, target.roomCode, abort.signal);
          if (leaving || navigating) return false;
          room = await client.joinById<SynchronizedRoomState>(roomId, options);
        }
        configureReconnection(room);
        if (navigating) {
          dropForNavigation(room);
          return false;
        }
        if (leaving) {
          await room.leave();
          return false;
        }
        if (!room.connection.isOpen) throw new ConnectionFailure('network-unavailable');
        attach(room, 'recovery' in target);
        return true;
      } catch (error) {
        if (room && active?.room === room) {
          active.detach();
          active = undefined;
        }
        if (room?.connection.isOpen) room.connection.close();
        if ('recovery' in target && !navigating) savedSession().clear();
        if (!leaving && !navigating) {
          const problem = describeConnectionFailure(error);
          publish('recovery' in target
            ? { status: 'unavailable', reason: problem.errorCode === 'room-unavailable' ? 'reservation-unavailable' : 'connection-lost' }
            : { status: 'error', ...problem });
        }
        return false;
      } finally {
        pending = undefined;
      }
    });
    pending = { key, result, abort };
    publish('recovery' in target ? { status: 'restoring' }
      : 'create' in target ? { status: 'creating' } : { status: 'joining', ...target });
    return result;
  }

  function leave(): Promise<void> {
    if (navigating) return Promise.resolve();
    savedSession().clear();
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
        publish({ status: 'error', ...describeConnectionFailure(error) });
      } finally {
        leaving = undefined;
      }
    });
    publish({ status: 'leaving' });
    return leaving;
  }

  function restore() {
    if (pending) return pending.key === 'restore' ? pending.result : Promise.resolve(false);
    if (active || leaving || navigating || snapshot !== idle) return Promise.resolve(false);
    const recovery = savedSession().read();
    return recovery ? connect({ recovery }) : Promise.resolve(false);
  }

  function pageExit() {
    navigating = true;
    pending?.abort.abort();
    if (!active) return;
    const connection = active;
    active = undefined;
    connection.detach();
    dropForNavigation(connection.room);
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
    if (!active?.room.connection.isOpen || active.recovering || snapshot.status !== 'connected') return false;
    let action: HumanActionRequest;
    if (request.scope === 'round') {
      const { actionGeneration, state } = snapshot;
      if (!actionGeneration || state?.phase !== 'active' || state.roundId !== request.roundId) return false;
      action = { ...request, actionGeneration };
      active.lastRoundRequest = request;
    } else action = request;
    active.room.send(ACTION_MESSAGE, action);
    return true;
  }

  return {
    getSnapshot: () => snapshot,
    subscribe,
    join: (roomId: string) => connect({ roomId }),
    joinByCode: (roomCode: string) => connect({ roomCode }),
    create: (crewSize?: CrewSize) => connect({ create: true, ...(crewSize === undefined ? {} : { crewSize }) }),
    leave,
    restore,
    pageExit,
    sendAction,
  };
}

function configureReconnection(room: Room<unknown, SynchronizedRoomState>) {
  const { connection } = room;
  const { transport } = connection;
  if (!('protocols' in transport) || !connection.url) {
    room.reconnection.enabled = false;
    return;
  }
  const endpoint = new URL(connection.url);
  room.reconnection.minUptime = 0;
  connection.reconnect = ({ reconnectionToken, skipHandshake }) => {
    const url = new URL(endpoint);
    if (skipHandshake) url.searchParams.set('skipHandshake', '1');
    offerCredential(connection, reconnectionToken, () => transport.connect(url.toString(), connection.options));
  };
  // The SDK treats a normal WebSocket close as terminal. Explicit room leave
  // uses its own consented close code.
  const onClose = connection.events.onclose;
  connection.events.onclose = (event: CloseEvent) => onClose?.(event.code === CloseCode.NORMAL_CLOSURE
    ? { code: CloseCode.ABNORMAL_CLOSURE, reason: event.reason }
    : event);
}

export function useRoomConnection(connection: ReturnType<typeof createRoomConnection>) {
  return useSyncExternalStore(connection.subscribe, connection.getSnapshot, connection.getSnapshot);
}
