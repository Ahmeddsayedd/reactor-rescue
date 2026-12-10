import { matchMaker, Room } from '@colyseus/core';
import { WebSocketClient } from '@colyseus/ws-transport';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SynchronizedRoomState } from '../../server/src/room-state.ts';
import { ReactorRescueRoom } from '../../server/src/reactor-rescue-room.ts';
import { startMultiplayerHarness, waitForRoomState } from '../../server/test/multiplayer-harness.ts';
import { ACTION_MESSAGE, type ActionRequest } from '../../shared/src/multiplayer.ts';
import { createRoomConnection } from './room-connection.ts';

let harness: Awaited<ReturnType<typeof startMultiplayerHarness>>;
let owner: Awaited<ReturnType<typeof harness.createRoom<SynchronizedRoomState>>>;
let connection: ReturnType<typeof createRoomConnection>;
let serverRoom: ConnectionTestRoom;
const rooms = new Map<string, ConnectionTestRoom>();
let nextJoin: (() => Promise<void>) | undefined;
let receivedAction: ActionRequest | undefined;

class ConnectionTestRoom extends Room<{ state: SynchronizedRoomState }> {
  onCreate() {
    rooms.set(this.roomId, this);
    this.setState(new SynchronizedRoomState());
    this.onMessage(ACTION_MESSAGE, (_client, action: ActionRequest) => { receivedAction = action; });
  }

  onJoin() {
    const gate = nextJoin;
    nextJoin = undefined;
    return gate?.();
  }

  onDispose() {
    rooms.delete(this.roomId);
  }
}

beforeAll(async () => {
  harness = await startMultiplayerHarness({ connection: ConnectionTestRoom });
});

beforeEach(async () => {
  receivedAction = undefined;
  owner = await harness.createRoom<SynchronizedRoomState>('connection');
  const room = rooms.get(owner.roomId);
  if (!room) throw new Error('Expected a server-side fixture room');
  serverRoom = room;
  connection = createRoomConnection(harness.origin);
});

afterEach(async () => {
  nextJoin = undefined;
  vi.unstubAllEnvs();
  await connection?.leave();
  await owner?.leave();
});

afterAll(async () => {
  await harness?.close();
});

it('joins once, reports server patches, and sends typed intents without changing server state', async () => {
  const joined = connection.join(owner.roomId);
  expect(connection.join(owner.roomId)).toBe(joined);
  expect(connection.getSnapshot()).toEqual({ status: 'joining', roomId: owner.roomId });
  expect(await joined).toBe(true);
  expect(await connection.join(owner.roomId)).toBe(true);
  expect(await connection.join('other-room')).toBe(false);
  expect(serverRoom.clients).toHaveLength(2);

  await vi.waitFor(() => expect(connection.getSnapshot()).toMatchObject({
    status: 'connected', roomId: owner.roomId, state: { phase: 'lobby', energy: 70 },
  }));
  const initial = connection.getSnapshot();
  const action: ActionRequest = { scope: 'lobby', requestId: 'ready-1', intent: { kind: 'set-ready', ready: true } };
  expect(connection.sendAction(action)).toBe(true);
  await vi.waitFor(() => expect(receivedAction).toEqual(action));
  expect(serverRoom.state.energy).toBe(70);

  serverRoom.state.energy = 55;
  await vi.waitFor(() => expect(connection.getSnapshot()).toMatchObject({ state: { energy: 55 } }));
  expect(initial).toMatchObject({ state: { energy: 70 } });
});

it('handles subscription replay and closes the room after the final unsubscribe', async () => {
  const beforeReplay = vi.fn();
  const unsubscribe = connection.subscribe(beforeReplay);
  expect(serverRoom.clients).toHaveLength(1);
  const joining = connection.join(owner.roomId);
  unsubscribe();
  beforeReplay.mockClear();
  const afterReplay = vi.fn();
  const unsubscribeAfterReplay = connection.subscribe(afterReplay);
  expect(connection.join(owner.roomId)).toBe(joining);
  expect(await joining).toBe(true);
  await vi.waitFor(() => expect(connection.getSnapshot()).toMatchObject({ state: { energy: 70 } }));
  expect(serverRoom.clients).toHaveLength(2);

  afterReplay.mockClear();
  serverRoom.state.energy = 54;
  await vi.waitFor(() => expect(afterReplay).toHaveBeenCalledTimes(1));
  expect(beforeReplay).not.toHaveBeenCalled();
  unsubscribeAfterReplay();
  await vi.waitFor(() => {
    expect(connection.getSnapshot().status).toBe('idle');
    expect(serverRoom.clients).toHaveLength(1);
  });
  expect(afterReplay).toHaveBeenCalledTimes(1);
  expect(connection.sendAction({ scope: 'lobby', requestId: 'ready-2', intent: { kind: 'set-ready', ready: true } }))
    .toBe(false);
});

it('reports a failed join and can retry successfully', async () => {
  expect(await connection.join('missing-room')).toBe(false);
  expect(connection.getSnapshot()).toEqual({ status: 'error', errorCode: 'room-unavailable', error: expect.any(String) });
  expect(await connection.join(owner.roomId)).toBe(true);
  expect(connection.getSnapshot().status).toBe('connected');
});

it('notifies a subscriber once when it resubscribes during an update', async () => {
  const listener = vi.fn(() => {
    unsubscribe();
    unsubscribe = connection.subscribe(listener);
  });
  let unsubscribe = connection.subscribe(listener);
  try {
    const joining = connection.join(owner.roomId);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(await joining).toBe(true);
  } finally {
    unsubscribe();
  }
});

it('uses a configured Vite endpoint when no explicit endpoint is supplied', async () => {
  vi.stubEnv('VITE_COLYSEUS_ENDPOINT', `  ${harness.origin}  `);
  connection = createRoomConnection();
  expect(await connection.join(owner.roomId)).toBe(true);
  expect(connection.getSnapshot()).toMatchObject({ status: 'connected', roomId: owner.roomId });
});

it('leaves a late join once and allows a fresh join after cleanup', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  nextJoin = () => { entered.resolve(); return release.promise; };
  const joining = connection.join(owner.roomId);
  try {
    await Promise.race([entered.promise, joining.then(() => {
      throw new Error('Join settled before it reached the server gate');
    })]);
    const leaving = connection.leave();
    expect(connection.leave()).toBe(leaving);
    expect(await connection.join(owner.roomId)).toBe(false);
    expect(connection.getSnapshot().status).toBe('leaving');
  } finally {
    release.resolve();
    await connection.leave();
  }
  expect(await joining).toBe(false);
  expect(connection.getSnapshot().status).toBe('idle');
  await vi.waitFor(() => expect(serverRoom.clients).toHaveLength(1));
  expect(await connection.join(owner.roomId)).toBe(true);
});

it('reports a server-driven disconnect and stops delivering room patches', async () => {
  expect(await connection.join(owner.roomId)).toBe(true);
  const peer = serverRoom.clients.find((client) => client.sessionId !== owner.sessionId);
  if (!peer) throw new Error('Expected the adapter to have a server-side connection');
  peer.leave();
  await vi.waitFor(() => expect(connection.getSnapshot()).toEqual({ status: 'error', errorCode: 'network-unavailable', error: expect.any(String) }));
  const disconnected = connection.getSnapshot();
  serverRoom.state.energy = 43;
  expect(connection.getSnapshot()).toBe(disconnected);
  await connection.leave();
  await connection.leave();
  expect(connection.getSnapshot()).toEqual({ status: 'idle' });
});

it('resumes the browser session with current round state and its original action history', async () => {
  expect(await connection.create(2)).toBe(true);
  const initial = connection.getSnapshot();
  if (initial.status !== 'connected') throw new Error('Expected the adapter to connect');
  const room = matchMaker.getLocalRoomById(initial.roomId);
  if (!(room instanceof ReactorRescueRoom)) throw new Error('Expected the production room');
  vi.spyOn(room.clock, 'tick').mockImplementation(() => {});
  const scheduler = vi.spyOn(room.clock, 'setInterval');
  const guest = await harness.joinRoom<SynchronizedRoomState>(initial.roomId);
  const snapshot = () => {
    const current = connection.getSnapshot();
    if (current.status !== 'connected') throw new Error('Expected the adapter to own a room');
    return current;
  };
  const send = async (action: ActionRequest) => {
    const previous = snapshot().lastActionAcknowledgement;
    expect(connection.sendAction(action)).toBe(true);
    await vi.waitFor(() => {
      expect(snapshot().lastActionAcknowledgement).not.toBe(previous);
      expect(snapshot().lastActionAcknowledgement).toMatchObject({ requestId: action.requestId, result: 'accepted' });
    });
  };
  const oldClient = room.clients.find((client) => client.sessionId !== guest.sessionId);
  if (!(oldClient instanceof WebSocketClient)) throw new Error('Expected the adapter WebSocket');
  guest.send(ACTION_MESSAGE, { scope: 'lobby', requestId: 'guest-role', intent: { kind: 'select-role', role: 'engineer' } });
  guest.send(ACTION_MESSAGE, { scope: 'lobby', requestId: 'guest-ready', intent: { kind: 'set-ready', ready: true } });
  await send({ scope: 'lobby', requestId: 'host-role', intent: { kind: 'select-role', role: 'operator' } });
  await send({ scope: 'lobby', requestId: 'host-ready', intent: { kind: 'set-ready', ready: true } });
  await waitForRoomState(guest, (state) => state.lobbyReady);
  await send({ scope: 'lobby', requestId: 'launch', intent: { kind: 'launch-round' } });
  const active = await waitForRoomState(guest, (state) => state.phase === 'active');
  const seatId = active.hostSeatId!;
  const playerId = active.crew.get(seatId)?.playerId;
  const action = { scope: 'round', roundId: active.roundId!, requestId: 'cool-once', intent: { kind: 'cool' } } as const;
  await send(action);
  const timer = scheduler.mock.results[0]?.value;
  if (!timer) throw new Error('Expected the active round timer');

  const originalLeave = room.onLeave.bind(room);
  const onLeave = vi.spyOn(room, 'onLeave').mockImplementationOnce((client, code) => {
    originalLeave(client, code);
    expect(room.state.crew.get(seatId)?.connected).toBe(false);
    timer.tick(1_000);
  });
  oldClient.ref.terminate();
  await vi.waitFor(() => {
    expect(snapshot()).toMatchObject({ seatId, state: {
      hostSeatId: seatId, roundId: action.roundId, elapsedTicks: 1,
      crew: { [seatId]: { playerId, role: 'operator', connected: true } },
    } });
  }, { timeout: 2_000 });
  onLeave.mockRestore();
  const serverSnapshot = room.state.toJSON();
  expect(snapshot().state).toMatchObject(serverSnapshot);
  expect(serverSnapshot.crew[seatId]?.actionEligibleTicks.cool).toBeGreaterThan(0);
  await send(action);
  expect(room.state.toJSON()).toEqual(serverSnapshot);
  expect(scheduler).toHaveBeenCalledTimes(1);
});
