import { matchMaker } from '@colyseus/core';
import { Client, type Room } from '@colyseus/sdk';
import { isDeepStrictEqual } from 'node:util';
import { expect, it, vi } from 'vitest';
import { recoverRoom } from '../../client/src/recovery-transport.ts';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ACTION_GENERATION_MESSAGE, MULTIPLAYER_PROTOCOL_VERSION,
  PLAYER_ROLES, REACTOR_RESCUE_ROOM, YOUR_SEAT_MESSAGE,
  type ActionAcknowledgement, type ActionRequest, type HumanActionRequest, type LobbyIntent,
} from '../../shared/src/multiplayer.ts';
import { startDelayedWebSocket } from '../test/delayed-websocket.ts';
import { getActionGeneration, sendGameplayAction, startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { ReactorRescueRoom } from './reactor-rescue-room.ts';
import type { SynchronizedRoomState } from './room-state.ts';

type CrewClient = Room<unknown, SynchronizedRoomState>;
const compatible = { protocolVersion: MULTIPLAYER_PROTOCOL_VERSION };
const timeout = 5_000;
let requestNumber = 0;

function action(client: CrewClient, request: ActionRequest | HumanActionRequest) {
  return new Promise<{ ack: ActionAcknowledgement; ms: number }>((resolve, reject) => {
    const started = performance.now();
    const unsubscribe = client.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (ack) => {
      if (ack.requestId !== request.requestId) return;
      clearTimeout(deadline);
      unsubscribe();
      resolve({ ack, ms: performance.now() - started });
    });
    const deadline = setTimeout(() => {
      unsubscribe();
      reject(new Error(`No acknowledgement for ${request.intent.kind} within ${timeout} ms`));
    }, timeout);
    sendGameplayAction(client, request);
  });
}

async function lobby(client: CrewClient, intent: LobbyIntent) {
  const { ack } = await action(client, { scope: 'lobby', requestId: `lobby-${++requestNumber}`, intent });
  expect(ack.result, intent.kind).toBe('accepted');
}

function controlledRound(host: CrewClient) {
  const room = matchMaker.getLocalRoomById(host.roomId);
  if (!(room instanceof ReactorRescueRoom)) throw new Error('Expected the production room');
  // Keep the real patch loop and sockets. Control only logical simulation ticks.
  vi.spyOn(room.clock, 'tick').mockImplementation(() => {});
  return { room, scheduler: vi.spyOn(room.clock, 'setInterval') };
}

async function synchronized(clients: CrewClient[], room: ReactorRescueRoom) {
  const snapshot = room.state.toJSON();
  await Promise.all(clients.map(async (client) => {
    // Schema snapshots omit unset fields. Equality covers telemetry, roster and
    // events without racing the next simulation tick.
    try {
      await waitForRoomState(client, (state) => isDeepStrictEqual(state.toJSON(), snapshot), timeout);
    } catch (error) {
      expect(client.state?.toJSON(), 'Authoritative snapshot did not synchronize').toEqual(snapshot);
      throw error;
    }
  }));
}

async function launch(clients: CrewClient[], room: ReactorRescueRoom) {
  await Promise.all(clients.map(async (client, index) => {
    await lobby(client, { kind: 'select-role', role: PLAYER_ROLES[index]! });
    await lobby(client, { kind: 'set-ready', ready: true });
  }));
  await Promise.all(clients.map((client) => waitForRoomState(client, (state) => state.lobbyReady, timeout)));
  await synchronized(clients, room);
  await lobby(clients[0]!, { kind: 'launch-round' });
  await synchronized(clients, room);
  const roundId = room.state.roundId;
  expect(roundId).toBeTruthy();
  return roundId!;
}

async function measure(clients: CrewClient[], room: ReactorRescueRoom, roundId: string) {
  const readings = { temperature: room.state.temperature, energy: room.state.energy };
  const request = { scope: 'round', roundId, requestId: 'cool', intent: { kind: 'cool' } } as const;
  const started = performance.now();
  const [reply, syncMs] = await Promise.all([
    action(clients[0]!, request),
    Promise.all(clients.map((client) => waitForRoomState(client, (state) =>
      state.roundId === roundId && state.temperature === readings.temperature - 12
      && state.energy === readings.energy - 6, timeout))).then(() => performance.now() - started),
  ]);
  expect(reply.ack).toMatchObject({ result: 'accepted', roundId, requestId: request.requestId });
  await synchronized(clients, room);
  return { request, ackMs: reply.ms, syncMs };
}

const profiles = [
  { name: 'baseline', delays: [0] },
  { name: 'moderate', delays: [60] },
  { name: 'elevated', delays: [150] },
  { name: 'high', delays: [350] },
  { name: 'variable', delays: [30, 190, 65, 110] },
] as const;

it.each(profiles)('replicates gameplay over the $name WebSocket path', async ({ name, delays }) => {
  const relays: Awaited<ReturnType<typeof startDelayedWebSocket>>[] = [];
  let nextRelay = 0;
  const harness = await startMultiplayerHarness({}, undefined, (origin) =>
    new Client(origin, { urlBuilder: relays[nextRelay++ % 2]?.route }));
  const reconnects: CrewClient[] = [];
  try {
    for (let index = 0; index < 2; index++) relays.push(await startDelayedWebSocket(harness.origin, delays));
    const [hostRelay, guestRelay] = [relays[0]!, relays[1]!];
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, { ...compatible, crewSize: 2 });
    const admission = await waitForRoomState(host, (state) => Boolean(state.roomCode), timeout);
    const guest = await harness.joinRoom<SynchronizedRoomState>(await harness.resolveRoomCode(admission.roomCode));
    await waitForRoomState(guest, (state) => state.crew?.size === 2, timeout);
    const { room, scheduler } = controlledRound(host);
    const roundId = await launch([host, guest], room);
    const timer = scheduler.mock.results[0]!.value;
    const counters = { ...hostRelay.forwarded };
    const { request, ackMs, syncMs } = await measure([host, guest], room, roundId);
    expect(hostRelay.forwarded.upstream).toBeGreaterThan(counters.upstream);
    expect(hostRelay.forwarded.downstream).toBeGreaterThan(counters.downstream);
    if (delays.length === 1 && delays[0] > 0) {
      // Lower bound with slack, only to catch bypass of the injected path.
      expect(ackMs).toBeGreaterThanOrEqual(2 * delays[0] - 15);
    }
    console.log(`${name} (2 seats): acknowledgement ${Math.round(ackMs)} ms, all clients synchronized ${Math.round(syncMs)} ms`);
    if (name !== 'moderate') return;

    const afterCooling = room.state.toJSON();
    expect((await action(host, request)).ack).toMatchObject({ result: 'accepted' });
    expect(room.state.toJSON()).toEqual(afterCooling);

    const makeRequest = (intent: Extract<ActionRequest, { scope: 'round' }>['intent']) =>
      ({ scope: 'round', roundId, requestId: intent.kind, intent } as const);
    const route = makeRequest({ kind: 'route-power' });
    expect((await action(guest, route)).ack).toMatchObject({ result: 'accepted' });
    await synchronized([host, guest], room);
    const guestSeat = [...room.state.crew.keys()].find((id) => id !== room.state.hostSeatId)!;
    const originalSeat = room.state.crew.get(guestSeat)!.toJSON();
    const oldGeneration = getActionGeneration(guest);
    expect(oldGeneration).toEqual(expect.any(String));
    const recovery = new URL(guest.connection.url!);
    const token = guest.reconnectionToken.split(':')[1]!;
    guest.reconnection.enabled = false;
    const droppedAt = performance.now();
    guestRelay.interrupt();
    await waitForRoomState(host, (state) => state.crew.get(guestSeat)?.connected === false, timeout);
    const repair = makeRequest({ kind: 'request-coordinated-repair' });
    expect((await action(host, repair)).ack).toMatchObject({ result: 'accepted' });
    const repairId = room.state.coordinatedRepairRequest!.id;
    await waitForRoomState(host, (state) => state.coordinatedRepairRequest?.id === repairId, timeout);
    guestRelay.resume();
    const resumedAt = performance.now();
    const restored = await recoverRoom(new Client(guestRelay.origin),
      [recovery.pathname.split('/').at(-2)!, guest.roomId, guest.sessionId, token],
      AbortSignal.timeout(timeout));
    reconnects.push(restored);
    restored.onMessage(YOUR_SEAT_MESSAGE, () => {});
    let actionGeneration: string | undefined;
    restored.onMessage<string>(ACTION_GENERATION_MESSAGE, (value) => { actionGeneration = value; });
    await synchronized([host, restored], room);
    expect(restored.sessionId).toBe(guest.sessionId);
    expect(restored.state.crew.get(guestSeat)?.toJSON()).toEqual(originalSeat);
    console.log(`moderate recovery: outage ${Math.round(resumedAt - droppedAt)} ms, restore and synchronize ${Math.round(performance.now() - resumedAt)} ms`);
    expect(actionGeneration).toEqual(expect.any(String));
    expect(actionGeneration).not.toBe(oldGeneration);
    const afterRecovery = room.state.toJSON();
    expect((await action(restored, { ...route, actionGeneration: actionGeneration! })).ack)
      .toMatchObject({ result: 'accepted' });
    expect(room.state.toJSON()).toEqual(afterRecovery);

    timer.tick(1_000);
    await synchronized([host, restored], room);
    const confirmation = makeRequest({ kind: 'confirm-coordinated-repair', cooperationRequestId: repairId });
    const beforeConfirm = room.state.toJSON();
    expect((await action(restored, { ...confirmation, actionGeneration: oldGeneration! })).ack)
      .toMatchObject({ result: 'rejected', code: 'seat-not-eligible' });
    expect(room.state.toJSON()).toEqual(beforeConfirm);
    expect((await action(restored, { ...confirmation, actionGeneration: actionGeneration! })).ack)
      .toMatchObject({ result: 'accepted' });
    await synchronized([host, restored], room);
    expect(restored.state.cooperationComplete).toBe(true);

    for (let tick = 1; tick < 180 && timer.active; tick++) timer.tick(1_000);
    await synchronized([host, restored], room);
    expect(restored.state).toMatchObject({ phase: 'ended', roundSummary: { roundId, cooperationComplete: true } });
    await lobby(host, { kind: 'replay', roundId });
    await synchronized([host, restored], room);
    expect(restored.state).toMatchObject({ phase: 'lobby', roomCode: admission.roomCode });
    const replayId = await launch([host, restored], room);
    expect(replayId).not.toBe(roundId);
    const replaySnapshot = room.state.toJSON();
    expect((await action(restored, { ...confirmation, actionGeneration: actionGeneration! })).ack)
      .toMatchObject({ result: 'rejected', code: 'wrong-round' });
    expect(room.state.toJSON()).toEqual(replaySnapshot);
  } finally {
    await Promise.allSettled(reconnects.map((room) => room.leave()));
    try { await harness.close(); } finally { await Promise.all(relays.map((relay) => relay.close())); }
  }
}, 25_000);

it.each([2, 4, 8])('measures %i simultaneous two- and four-seat rooms', async (roomCount) => {
  const harness = await startMultiplayerHarness({});
  try {
    const staged: { clients: CrewClient[]; room: ReactorRescueRoom; roundId: string }[] = [];
    while (staged.length < roomCount) {
      const crewSize = staged.length % 2 === 0 ? 2 : 4;
      const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, { ...compatible, crewSize });
      const clients = [host];
      const admission = await waitForRoomState(host, (state) => Boolean(state.roomCode), timeout);
      const roomId = await harness.resolveRoomCode(admission.roomCode);
      for (let seat = 1; seat < crewSize; seat++) clients.push(await harness.joinRoom<SynchronizedRoomState>(roomId));
      const { room } = controlledRound(host);
      staged.push({ clients, room, roundId: await launch(clients, room) });
    }
    const measurements = await Promise.all(staged.map(async ({ clients, room, roundId }) => {
      const sample = await measure(clients, room, roundId);
      return { seats: clients.length, ack: Math.round(sample.ackMs), sync: Math.round(sample.syncMs) };
    }));
    expect(new Set(staged.map(({ roundId }) => roundId)).size).toBe(roomCount);
    expect(new Set(staged.map(({ room }) => room.state.roomCode)).size).toBe(roomCount);
    console.log(`baseline, ${roomCount} concurrent rooms: ${JSON.stringify(measurements)}`);
  } finally {
    await harness.close();
  }
}, 20_000);
