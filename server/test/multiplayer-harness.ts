import type { Room as ServerRoom } from '@colyseus/core';
import { Client, type Room } from '@colyseus/sdk';
import { ACTION_GENERATION_MESSAGE, ACTION_MESSAGE, MULTIPLAYER_PROTOCOL_VERSION } from '../../shared/src/multiplayer.ts';
import { createMultiplayerServer } from '../src/http.ts';

let serverActive = false;
const actionGenerations = new WeakMap<object, string>();

export function getActionGeneration(room: object) {
  return actionGenerations.get(room);
}

export function sendGameplayAction<State, Action extends { scope?: string }>(room: Room<unknown, State>, action: Action) {
  room.send(ACTION_MESSAGE, action.scope === 'round'
    ? { actionGeneration: actionGenerations.get(room), ...action }
    : action);
}

export async function startMultiplayerHarness(
  roomTypes: Record<string, new () => ServerRoom>,
  trafficNow?: () => number,
  makeClient = (origin: string) => new Client(origin),
) {
  if (serverActive) throw new Error('Close the active multiplayer harness before starting another in this worker');
  const { httpServer, gameServer, listen, stop } = createMultiplayerServer(undefined, trafficNow);
  serverActive = true;
  const registeredRooms: string[] = [];
  const leaveRooms: (() => Promise<number>)[] = [];
  let closing: Promise<void> | undefined;

  async function shutdown() {
    try {
      const results = await Promise.allSettled(leaveRooms.map((leave) => leave()));
      await stop();
      const failures = results.filter((result) => result.status === 'rejected');
      if (failures.length) {
        throw new AggregateError(failures.map((result) => result.reason), 'Could not close all multiplayer clients');
      }
    } finally {
      for (const name of registeredRooms) gameServer.removeRoomType(name);
      serverActive = false;
    }
  }

  function close() {
    return closing ??= shutdown();
  }

  try {
    for (const [name, room] of Object.entries(roomTypes)) {
      gameServer.define(name, room);
      registeredRooms.push(name);
    }
    await listen(0, '127.0.0.1');
    const address = httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Expected an ephemeral TCP listener');
    const origin = `http://127.0.0.1:${address.port}`;

    async function connect<State>(join: (client: Client) => Promise<Room<unknown, State>>) {
      if (closing) throw new Error('The multiplayer harness is closing');
      const room = await join(makeClient(origin));
      room.onMessage<string>(ACTION_GENERATION_MESSAGE, (generation) => actionGenerations.set(room, generation));
      if (closing) {
        await room.leave();
        throw new Error('The multiplayer harness closed during connection');
      }
      leaveRooms.push(() => room.leave());
      return room;
    }

    return {
      origin,
      async resolveRoomCode(code: string | undefined): Promise<string> {
        if (!code) throw new Error('Expected a synchronized room code');
        const response = await fetch(new URL(`/room-code?code=${encodeURIComponent(code)}`, origin), {
          signal: AbortSignal.timeout(2_000),
        });
        if (!response.ok) throw new Error(`Room code lookup returned HTTP ${response.status}`);
        const { roomId } = await response.json() as { roomId?: unknown };
        if (typeof roomId !== 'string' || !roomId) throw new Error('Expected a resolved room ID');
        return roomId;
      },
      createRoom: <State>(name: string, options: Record<string, unknown> = { protocolVersion: MULTIPLAYER_PROTOCOL_VERSION }) =>
        connect<State>((client) => client.create<State>(name, options)),
      joinRoom: <State>(id: string, options: Record<string, unknown> = { protocolVersion: MULTIPLAYER_PROTOCOL_VERSION }) =>
        connect<State>((client) => client.joinById<State>(id, options)),
      stopServer: stop,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Match either the already-decoded snapshot or a later patch. */
export function waitForRoomState<State>(
  room: Room<unknown, State>,
  matches: (state: State) => boolean,
  timeoutMs = 2_000,
): Promise<State> {
  return new Promise((resolve, reject) => {
    function cleanup() {
      clearTimeout(timeout);
      room.onStateChange.remove(check);
      room.onLeave.remove(left);
    }

    function check(state: State) {
      try {
        if (state != null && matches(state)) {
          cleanup();
          resolve(state);
        }
      } catch (error) {
        cleanup();
        reject(error);
      }
    }

    function left() {
      cleanup();
      reject(new Error('Room connection closed before the expected state arrived'));
    }

    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`Room state condition was not met within ${timeoutMs} ms`));
    }, timeoutMs);
    room.onStateChange(check);
    room.onLeave(left);
    if (room.connection.isOpen) check(room.state);
    else left();
  });
}
