import { CloseCode, getMessageBytes, matchMaker } from '@colyseus/core';
import { Client, Protocol, type Room, type SeatReservation } from '@colyseus/sdk';
import { WebSocketClient } from '@colyseus/ws-transport';
import { expect, it, vi } from 'vitest';
import { recoverRoom } from '../../client/src/recovery-transport.ts';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ACTION_GENERATION_MESSAGE, ACTION_MESSAGE, IDENTITY_CLAIM_MATCHMAKE_CODE,
  MULTIPLAYER_PROTOCOL_VERSION, REACTOR_RESCUE_ROOM, RECONNECT_SUBPROTOCOL, ROOM_FULL_MATCHMAKE_CODE, YOUR_SEAT_MESSAGE,
  type ActionAcknowledgement, type ActionRequest, type HumanActionRequest, type LobbyIntent,
} from '../../shared/src/multiplayer.ts';
import { sendGameplayAction, startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { DISCONNECTED_SEAT_GRACE_MS, isRecoverableDisconnect, LOBBY_EXPIRATION_MS, ReactorRescueRoom } from './reactor-rescue-room.ts';
import type { SynchronizedRoomState } from './room-state.ts';

type CrewClient = Room<unknown, SynchronizedRoomState>;
const compatible = { protocolVersion: MULTIPLAYER_PROTOCOL_VERSION };

function productionRoom(client: CrewClient) {
  const room = matchMaker.getLocalRoomById(client.roomId);
  if (!(room instanceof ReactorRescueRoom)) throw new Error('Expected production room');
  return room;
}

function drop(room: ReactorRescueRoom, client: CrewClient) {
  client.reconnection.enabled = false;
  const socket = room.clients.find(({ sessionId }) => sessionId === client.sessionId);
  if (!(socket instanceof WebSocketClient)) throw new Error('Expected client WebSocket');
  socket.ref.terminate();
  return socket;
}

async function sendAction(client: CrewClient, action: ActionRequest | HumanActionRequest) {
  let reply: ActionAcknowledgement | undefined;
  const unsubscribe = client.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (ack) => {
    if (ack.requestId === action.requestId) reply = ack;
  });
  try {
    sendGameplayAction(client, action);
    await vi.waitFor(() => expect(reply).toBeDefined());
    return reply;
  } finally {
    unsubscribe();
  }
}

function lobby(client: CrewClient, intent: LobbyIntent) {
  return sendAction(client, { scope: 'lobby', requestId: 'reservation-test', intent });
}

async function launchTwoHumans(host: CrewClient, guest: CrewClient) {
  const room = productionRoom(host);
  vi.spyOn(room.clock, 'tick').mockImplementation(() => {});
  const scheduler = vi.spyOn(room.clock, 'setInterval');
  for (const [client, role] of [[host, 'engineer'], [guest, 'operator']] as const) {
    expect(await lobby(client, { kind: 'select-role', role })).toMatchObject({ result: 'accepted' });
    expect(await lobby(client, { kind: 'set-ready', ready: true })).toMatchObject({ result: 'accepted' });
  }
  expect(await lobby(host, { kind: 'launch-round' })).toMatchObject({ result: 'accepted' });
  const timer = scheduler.mock.results[0]?.value;
  const { roundId, hostSeatId } = room.state;
  const guestSeatId = [...room.state.crew.keys()].find((id) => id !== hostSeatId);
  if (!timer || !roundId || !hostSeatId || !guestSeatId) throw new Error('Expected a two-human round');
  return { room, timer, roundId, hostSeatId, guestSeatId };
}

it.each([
  [CloseCode.ABNORMAL_CLOSURE, true], [CloseCode.GOING_AWAY, true],
  [CloseCode.NO_STATUS_RECEIVED, true], [CloseCode.NORMAL_CLOSURE, true],
  [CloseCode.MAY_TRY_RECONNECT, true],
  [CloseCode.CONSENTED, false], [CloseCode.SERVER_SHUTDOWN, false],
  [CloseCode.WITH_ERROR, false], [CloseCode.FAILED_TO_RECONNECT, false],
] as const)('classifies close code %i as recoverable %s', (code, recoverable) => {
  expect(isRecoverableDisconnect(code)).toBe(recoverable);
});

it('holds identity, role and final capacity slot until expiry without extending on duplicate drop', async () => {
  const harness = await startMultiplayerHarness({});
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, { ...compatible, crewSize: 2 });
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const room = productionRoom(host);
    expect(await lobby(guest, { kind: 'select-role', role: 'engineer' })).toMatchObject({ result: 'accepted' });
    expect(await lobby(guest, { kind: 'set-ready', ready: true })).toMatchObject({ result: 'accepted' });
    const [guestSeat, player] = [...room.state.crew].find(([id]) => id !== room.state.hostSeatId)!;
    const { playerId, displayName, joinOrder } = player;
    const socket = drop(room, guest);
    const held = await waitForRoomState(host, (state) => state.crew?.get(guestSeat)?.connected === false);
    expect(held.crew.get(guestSeat)).toMatchObject({ playerId, displayName, joinOrder, role: 'engineer', ready: false });
    expect(await lobby(host, { kind: 'select-role', role: 'engineer' })).toMatchObject({ code: 'role-unavailable' });
    expect(await lobby(host, { kind: 'add-bot' })).toMatchObject({ code: 'room-full' });
    expect(await lobby(host, { kind: 'select-role', role: 'operator' })).toMatchObject({ result: 'accepted' });
    expect(await lobby(host, { kind: 'set-ready', ready: true })).toMatchObject({ result: 'accepted' });
    expect(await lobby(host, { kind: 'launch-round' })).toMatchObject({ code: 'lobby-not-ready' });
    await expect(harness.joinRoom(host.roomId, { ...compatible, seatId: guestSeat, playerId }))
      .rejects.toMatchObject({ code: IDENTITY_CLAIM_MATCHMAKE_CODE });
    await expect(harness.joinRoom(host.roomId)).rejects.toMatchObject({ code: ROOM_FULL_MATCHMAKE_CODE });

    now = DISCONNECTED_SEAT_GRACE_MS - 1;
    await room.onLeave(socket, CloseCode.ABNORMAL_CLOSURE);
    await expect(harness.joinRoom(host.roomId)).rejects.toMatchObject({ code: ROOM_FULL_MATCHMAKE_CODE });
    now++;
    const replacement = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const roster = await waitForRoomState(replacement, (state) => state.crew?.size === 2 && !state.crew.has(guestSeat));
    expect([...roster.crew.values()].some((seat) => seat.playerId === playerId)).toBe(false);
    expect(await lobby(replacement, { kind: 'select-role', role: 'engineer' })).toMatchObject({ result: 'accepted' });
    expect(room.state.crew.size).toBe(2);
  } finally {
    clock.mockRestore();
    await harness.close();
  }
});

it('releases an intentional leave immediately, including when another seat is held', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, { ...compatible, crewSize: 3 });
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const departing = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const room = productionRoom(host);
    drop(room, guest);
    await waitForRoomState(host, (state) => [...state.crew.values()].some((seat) => !seat.connected));
    expect(await lobby(host, { kind: 'set-crew-size', crewSize: 2 })).toMatchObject({ code: 'capacity-below-occupancy' });
    await departing.leave();
    await waitForRoomState(host, (state) => state.crew?.size === 2);
    const response = await fetch(`${harness.origin}/matchmake/joinById/${host.roomId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(compatible),
    });
    expect(response.ok).toBe(true);
    const reservation: SeatReservation = await response.json();
    expect(await lobby(host, { kind: 'set-crew-size', crewSize: 2 })).toMatchObject({ code: 'capacity-below-occupancy' });
    await expect(harness.joinRoom(host.roomId)).rejects.toMatchObject({ code: ROOM_FULL_MATCHMAKE_CODE });
    const newcomer = await new Client(harness.origin).consumeSeatReservation<SynchronizedRoomState>(reservation);
    try {
      await waitForRoomState(newcomer, (state) => state.crew?.size === 3);
      expect([...room.state.crew.values()].filter((seat) => !seat.connected)).toHaveLength(1);
    } finally {
      await newcomer.leave();
    }
  } finally {
    await harness.close();
  }
});

it('starts abandoned-lobby expiration only after the last human hold ends', async () => {
  const harness = await startMultiplayerHarness({});
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const room = productionRoom(host);
    const code = room.state.roomCode;
    await waitForRoomState(host, (state) => state.crew?.size === 1);
    drop(room, host);
    await vi.waitFor(() => expect(room.state.crew.get(room.state.hostSeatId!)?.connected).toBe(false));
    // Lookup must reconcile both deadlines even without a patch between them.
    room.patchRate = null;
    const lookup = () => fetch(`${harness.origin}/room-code?code=${code}`);
    now = DISCONNECTED_SEAT_GRACE_MS + LOBBY_EXPIRATION_MS - 1;
    expect((await lookup()).status).toBe(200);
    expect(room.state.crew.size).toBe(0);
    now++;
    const expired = await lookup();
    expect(expired.status).toBe(404);
    await expect(expired.json()).resolves.toEqual({ error: 'expired-room-code' });
    await vi.waitFor(() => expect(matchMaker.getLocalRoomById(host.roomId)).toBeUndefined());
    expect(room.clock.running).toBe(false);
    expect(room.clock.delayed).toHaveLength(0);
  } finally {
    clock.mockRestore();
    await harness.close();
  }
});

function attemptReconnect(url: URL, credential: string) {
  const socket = new WebSocket(url, [RECONNECT_SUBPROTOCOL, `${RECONNECT_SUBPROTOCOL}.${credential}`]);
  socket.binaryType = 'arraybuffer';
  const joined = new Promise<boolean>((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error('Reconnect socket did not join or close within 2 seconds'));
    }, 2_000);
    function finish(accepted: boolean) {
      clearTimeout(timeout);
      socket.removeEventListener('message', receive);
      socket.removeEventListener('close', closed);
      resolve(accepted);
    }
    function closed() {
      finish(false);
    }
    function receive({ data }: MessageEvent<ArrayBuffer>) {
      const code = new Uint8Array(data)[0];
      if (code === Protocol.JOIN_ROOM) socket.send(Uint8Array.of(Protocol.JOIN_ROOM));
      if (code === Protocol.ROOM_STATE) finish(true);
    }
    socket.addEventListener('close', closed, { once: true });
    socket.addEventListener('message', receive);
  });
  return { socket, joined };
}

it('converges after simultaneous drops, a second host interruption, takeover, and replay', async () => {
  let now = 0;
  const harness = await startMultiplayerHarness({}, () => now);
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  const recovered: CrewClient[] = [];
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, { ...compatible, crewSize: 3 });
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const observer = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const room = productionRoom(host);
    const [hostSeat, guestSeat, observerSeat] = [...room.state.crew.keys()];
    if (!hostSeat || !guestSeat || !observerSeat) throw new Error('Expected three distinct crew seats');
    expect(await lobby(observer, { kind: 'select-role', role: 'technician' })).toMatchObject({ result: 'accepted' });
    expect(await lobby(observer, { kind: 'set-ready', ready: true })).toMatchObject({ result: 'accepted' });
    const { timer, roundId } = await launchTwoHumans(host, guest);
    const oldRound = { scope: 'round', roundId } as const;
    const route = { ...oldRound, requestId: 'route', intent: { kind: 'route-power' } } as const;
    expect(await sendAction(guest, route)).toMatchObject({ result: 'accepted' });
    expect(await sendAction(guest, {
      ...oldRound, requestId: 'repair', intent: { kind: 'request-coordinated-repair' },
    })).toMatchObject({ result: 'accepted' });
    const repair = room.state.coordinatedRepairRequest?.toJSON();
    if (!repair) throw new Error('Expected an open cooperative repair');
    const originalSeats = [hostSeat, guestSeat].map((id) => room.state.crew.get(id)!.toJSON());
    const energyBeforeDrop = room.state.energy;

    async function resume(client: CrewClient) {
      const url = new URL(client.connection.url!);
      const credential = client.reconnectionToken.split(':')[1]!;
      const processId = url.pathname.split('/').at(-2)!;
      const restored = await recoverRoom(new Client(harness.origin),
        [processId, client.roomId, client.sessionId, credential], new AbortController().signal);
      recovered.push(restored);
      let generation: string | undefined;
      restored.onMessage<string>(ACTION_GENERATION_MESSAGE, (value) => { generation = value; });
      restored.onMessage(YOUR_SEAT_MESSAGE, () => {});
      await vi.waitFor(() => expect(generation).toEqual(expect.any(String)));
      expect(restored.sessionId).toBe(client.sessionId);
      expect(restored.reconnectionToken === client.reconnectionToken).toBe(false);
      return { restored, generation: generation! };
    }

    drop(room, host);
    drop(room, guest);
    const held = await waitForRoomState(observer, (state) =>
      [hostSeat, guestSeat].every((id) => state.crew.get(id)?.connected === false));
    expect(held.hostSeatId).toBe(hostSeat);
    for (const [index, id] of [hostSeat, guestSeat].entries()) {
      expect(held.crew.get(id)?.toJSON()).toEqual({ ...originalSeats[index], connected: false });
    }
    now += 1_000;
    timer.tick(1_000);
    await waitForRoomState(observer, (state) => state.elapsedTicks === 1);
    const [guestResult, hostResult] = await Promise.allSettled([resume(guest), resume(host)]);
    if (guestResult.status === 'rejected') throw guestResult.reason;
    if (hostResult.status === 'rejected') throw hostResult.reason;
    const guestRecovery = guestResult.value;
    const hostRecovery = hostResult.value;
    const roundSnapshot = room.state.toJSON();
    for (const client of [observer, guestRecovery.restored, hostRecovery.restored]) {
      await vi.waitFor(() => expect(client.state?.toJSON()).toEqual(roundSnapshot));
    }
    expect(roundSnapshot).toMatchObject({ elapsedTicks: 1, roundId, hostSeatId: hostSeat, coordinatedRepairRequest: repair });
    expect(roundSnapshot.energy).toBeLessThan(energyBeforeDrop);
    expect([hostSeat, guestSeat].map((id) => room.state.crew.get(id)!.toJSON())).toEqual(originalSeats);
    expect(await sendAction(guestRecovery.restored, { ...route, actionGeneration: guestRecovery.generation }))
      .toMatchObject({ result: 'accepted' });
    expect(room.state.toJSON()).toEqual(roundSnapshot);
    expect(await sendAction(hostRecovery.restored, {
      ...oldRound, actionGeneration: hostRecovery.generation, requestId: 'confirm',
      intent: { kind: 'confirm-coordinated-repair', cooperationRequestId: repair.id },
    })).toMatchObject({ result: 'accepted' });
    await waitForRoomState(observer, (state) => state.cooperationComplete);

    const formerHost = hostRecovery.restored;
    const oldHostUrl = new URL(formerHost.connection.url!);
    const expiredCredential = formerHost.reconnectionToken.split(':')[1]!;
    drop(room, formerHost);
    await waitForRoomState(observer, (state) => state.crew.get(hostSeat)?.connected === false);
    now += DISCONNECTED_SEAT_GRACE_MS;
    timer.tick(1_000);
    const takeover = await waitForRoomState(observer, (state) =>
      state.hostSeatId === guestSeat && state.crew.get(hostSeat)?.botOrigin === 'takeover');
    expect(takeover.crew.get(hostSeat)).toMatchObject({ role: 'engineer', isBot: true });
    expect(takeover.crew.get(hostSeat)?.playerId).not.toBe(originalSeats[0]?.playerId);
    expect(takeover).toMatchObject({ roundId, cooperationComplete: true });
    expect(await attemptReconnect(oldHostUrl, expiredCredential).joined).toBe(false);

    for (let tick = 2; tick < 180 && timer.active; tick++) {
      now += 1_000;
      timer.tick(1_000);
    }
    const ended = await waitForRoomState(observer, (state) => state.phase === 'ended');
    expect(ended.roundSummary?.toJSON()).toMatchObject({ roundId, cooperationComplete: true });
    await vi.waitFor(() => expect(guestRecovery.restored.state.toJSON()).toEqual(ended.toJSON()));
    expect(await lobby(observer, { kind: 'replay', roundId })).toMatchObject({ code: 'host-required' });
    expect(await lobby(guestRecovery.restored, { kind: 'replay', roundId })).toMatchObject({ result: 'accepted' });
    const lobbyState = await waitForRoomState(observer, (state) => state.phase === 'lobby');
    expect(lobbyState.hostSeatId).toBe(guestSeat);
    expect([...lobbyState.crew.keys()]).toEqual([guestSeat, observerSeat]);
    for (const client of [observer, guestRecovery.restored]) {
      expect(await lobby(client, { kind: 'set-ready', ready: true })).toMatchObject({ result: 'accepted' });
    }
    expect(await lobby(guestRecovery.restored, { kind: 'launch-round' })).toMatchObject({ result: 'accepted' });
    const next = await waitForRoomState(observer, (state) => state.phase === 'active' && state.roundId !== roundId);
    const before = room.state.toJSON();
    const actionGeneration = guestRecovery.generation;
    expect(await sendAction(guestRecovery.restored, { ...route, actionGeneration })).toMatchObject({ code: 'wrong-round' });
    expect(room.state.toJSON()).toEqual(before);
    const reusedId = { ...route, roundId: next.roundId!, actionGeneration };
    expect(await sendAction(guestRecovery.restored, reusedId)).toMatchObject({ result: 'accepted' });
    const routed = room.state.toJSON();
    expect(routed).not.toEqual(before);
    expect(await sendAction(guestRecovery.restored, reusedId)).toMatchObject({ result: 'accepted' });
    expect(room.state.toJSON()).toEqual(routed);
    await vi.waitFor(() => expect(observer.state.toJSON()).toEqual(routed));
  } finally {
    try {
      await Promise.all(recovered.filter((client) => client.connection.isOpen).map((client) => client.leave()));
    } finally {
      clock.mockRestore();
      await harness.close();
    }
  }
}, 10_000);

it('rejects obsolete connections and buffered round actions after restoring the same human seat', async () => {
  const harness = await startMultiplayerHarness({});
  let restored: CrewClient | undefined;
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, { ...compatible, crewSize: 2 });
    let oldGeneration: string | undefined;
    host.onMessage<string>(ACTION_GENERATION_MESSAGE, (generation) => { oldGeneration = generation; });
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const { room, roundId, hostSeatId } = await launchTwoHumans(host, guest);
    if (!oldGeneration) throw new Error('Expected the original action generation');
    const original = room.clients.get(host.sessionId);
    if (!(original instanceof WebSocketClient)) throw new Error('Expected the original WebSocket client');
    const deliverOldFrame = original.ref.listeners('message').at(-1);
    if (!deliverOldFrame) throw new Error('Expected the original frame handler');
    const round = { scope: 'round', roundId } as const;
    const cooling = { ...round, requestId: 'cool-once', intent: { kind: 'cool' } } as const;
    expect(await sendAction(host, cooling)).toMatchObject({ result: 'accepted' });
    expect(await sendAction(guest, { ...round, requestId: 'open', intent: { kind: 'request-coordinated-repair' } }))
      .toMatchObject({ result: 'accepted' });
    const confirmation = {
      ...round, requestId: 'confirm-once', intent: {
        kind: 'confirm-coordinated-repair', cooperationRequestId: room.state.coordinatedRepairRequest!.id,
      },
    } as const;

    const processId = new URL(host.connection.url!).pathname.split('/').at(-2)!;
    const credential = host.reconnectionToken.split(':')[1]!;
    drop(room, host);
    await waitForRoomState(guest, (state) => state.crew.get(hostSeatId)?.connected === false);
    restored = await recoverRoom(new Client(harness.origin),
      [processId, host.roomId, host.sessionId, credential], new AbortController().signal);
    let actionGeneration: string | undefined;
    restored.onMessage<string>(ACTION_GENERATION_MESSAGE, (generation) => { actionGeneration = generation; });
    await vi.waitFor(() => expect(actionGeneration).toEqual(expect.any(String)));
    if (!actionGeneration) throw new Error('Expected the restored action generation');
    expect(actionGeneration).not.toBe(oldGeneration);
    const before = room.state.toJSON();

    // Colyseus may keep the old client object with a reference to the new socket.
    // Deliver a delayed callback with the current generation to exercise the exact connection check.
    const obsoleteReply = vi.spyOn(original, 'send').mockImplementation(() => {});
    try {
      deliverOldFrame(getMessageBytes.raw(Protocol.ROOM_DATA, ACTION_MESSAGE, { ...confirmation, actionGeneration }));
      expect(obsoleteReply).not.toHaveBeenCalled();
    } finally {
      obsoleteReply.mockRestore();
    }
    room.onLeave(original, CloseCode.CONSENTED);
    for (const action of [cooling, confirmation]) {
      expect(await sendAction(restored, { ...action, actionGeneration: oldGeneration }))
        .toMatchObject({ result: 'rejected', code: 'seat-not-eligible', roundId, requestId: action.requestId });
    }
    expect(room.state.toJSON()).toEqual(before);
    expect(await sendAction(restored, { ...cooling, actionGeneration })).toMatchObject({ result: 'accepted' });
    expect(room.state.toJSON()).toEqual(before);
    expect(await sendAction(restored, { ...confirmation, actionGeneration })).toMatchObject({ result: 'accepted' });
    const completed = room.state.toJSON();
    expect(completed.cooperationComplete).toBe(true);
    expect(completed.energy).toBeLessThan(before.energy);
    expect(await sendAction(restored, { ...confirmation, actionGeneration })).toMatchObject({ result: 'accepted' });
    expect(room.state.toJSON()).toEqual(completed);
  } finally {
    await restored?.leave();
    await harness.close();
  }
});

it('takes over an intentional vacancy in place and keeps the seat bound to its round rules', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, { ...compatible, crewSize: 2 });
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const { room, timer, roundId, hostSeatId, guestSeatId } = await launchTwoHumans(host, guest);
    const original = room.state.crew.get(guestSeatId)!.toJSON();
    const credential = guest.reconnectionToken.split(':')[1]!;
    const url = new URL(guest.connection.url!);
    const socket = room.clients.get(guest.sessionId)!;
    for (let tick = 0; tick < 40; tick++) timer.tick(1_000);
    const round = { scope: 'round', roundId } as const;
    expect(await sendAction(guest, { ...round, requestId: 'cool', intent: { kind: 'cool' } }))
      .toMatchObject({ result: 'accepted' });
    expect(await sendAction(guest, { ...round, requestId: 'open', intent: { kind: 'request-coordinated-repair' } }))
      .toMatchObject({ result: 'accepted' });
    const { crew: beforeCrew, ...beforeRound } = room.state.toJSON();
    await guest.leave();
    const patched = await waitForRoomState(host, (state) => state.crew.get(guestSeatId)?.isBot === true);
    const { crew: afterCrew, ...afterRound } = patched.toJSON();
    expect(afterRound).toEqual(beforeRound);
    expect(Object.keys(afterCrew)).toEqual(Object.keys(beforeCrew));
    const bot = patched.crew.get(guestSeatId)!;
    expect(bot).toMatchObject({
      role: original.role, joinOrder: original.joinOrder, connected: false, botOrigin: 'takeover',
      displayName: `Bot ${original.joinOrder}`,
    });
    expect(bot.playerId).toBeTruthy();
    expect(bot.playerId).not.toBe(original.playerId);
    expect(bot.actionEligibleTicks.get('cool')).toBe(44);
    expect(patched.activeIncident).toBe('cooling-malfunction');
    expect(patched.hostSeatId).toBe(hostSeatId);
    const publicState = JSON.stringify(patched.toJSON());
    expect(publicState.includes(credential) || publicState.includes(guest.sessionId)).toBe(false);
    expect(await attemptReconnect(url, credential).joined).toBe(false);
    const botIdentity = bot.playerId;
    room.onLeave(socket, CloseCode.CONSENTED);
    room.expireDisconnectedSeats();
    expect(room.state.crew.get(guestSeatId)?.playerId).toBe(botIdentity);

    timer.tick(1_000);
    timer.tick(1_000);
    expect(room.state.crew.get(guestSeatId)?.actionEligibleTicks.get('cool')).toBe(44);
    expect(room.state.crew.get(guestSeatId)?.actionEligibleTicks.get('route-power')).toBe(48);
    expect(room.state.energy).toBe(42);
    expect(room.state.cooperationComplete).toBe(false);
    const cooperationRequestId = room.state.coordinatedRepairRequest!.id;
    expect(room.state.coordinatedRepairRequest?.requestingSeatId).toBe(guestSeatId);
    expect(await sendAction(host, {
      ...round, requestId: 'confirm', intent: { kind: 'confirm-coordinated-repair', cooperationRequestId },
    })).toMatchObject({ result: 'accepted' });
    expect(room.state.cooperationComplete).toBe(true);

    for (let tick = 42; tick < 180 && timer.active; tick++) timer.tick(1_000);
    await waitForRoomState(host, (state) => state.phase === 'ended');
    expect(timer.active).toBe(false);
    expect(room.state.roundSummary?.crew.find((seat) => seat.seatId === guestSeatId))
      .toMatchObject({ playerId: original.playerId, isBot: false });
    expect(await lobby(host, { kind: 'replay', roundId })).toMatchObject({ result: 'accepted' });
    await waitForRoomState(host, (state) => state.phase === 'lobby' && !state.crew.has(guestSeatId));
    const newcomer = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    expect(await lobby(newcomer, { kind: 'select-role', role: 'operator' })).toMatchObject({ result: 'accepted' });
  } finally {
    await harness.close();
  }
});

it.each(['before', 'at', 'crossing'] as const)('resolves an active host reconnect %s the deadline', async (timing) => {
  const harness = await startMultiplayerHarness({});
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, { ...compatible, crewSize: 2 });
    let actionGeneration: string | undefined;
    host.onMessage<string>(ACTION_GENERATION_MESSAGE, (generation) => { actionGeneration = generation; });
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const { room, timer, roundId, hostSeatId, guestSeatId } = await launchTwoHumans(host, guest);
    const playerId = room.state.crew.get(hostSeatId)?.playerId;
    const url = new URL(host.connection.url!);
    const credential = host.reconnectionToken.split(':')[1]!;
    const dropped = drop(room, host);
    await waitForRoomState(guest, (state) => state.crew.get(hostSeatId)?.connected === false);
    now = DISCONNECTED_SEAT_GRACE_MS - 1;
    room.onLeave(dropped, CloseCode.ABNORMAL_CLOSURE);
    timer.tick(1_000);
    timer.tick(1_000);
    expect(room.state).toMatchObject({ roundId, hostSeatId, elapsedTicks: 2 });
    expect(room.state.coordinatedRepairRequest).toBeUndefined();
    expect(room.state.crew.get(hostSeatId)).toMatchObject({ connected: false, isBot: false, playerId });

    const before = timing === 'before';
    const restore = room.onReconnect.bind(room);
    const restoration = vi.spyOn(room, 'onReconnect').mockImplementationOnce((client) => {
      if (timing === 'crossing') now++;
      restore(client);
    });
    if (timing === 'at') now++;
    const attempt = attemptReconnect(url, credential);
    try {
      expect(await attempt.joined).toBe(before);
      expect(restoration).toHaveBeenCalledTimes(timing === 'at' ? 0 : 1);
      now = DISCONNECTED_SEAT_GRACE_MS;
      room.expireDisconnectedSeats();
      room.expireDisconnectedSeats();
      expect(await attemptReconnect(url, credential).joined).toBe(false);
      const state = await waitForRoomState(guest, (snapshot) => snapshot.hostSeatId === (before ? hostSeatId : guestSeatId)
        && snapshot.crew.get(hostSeatId)?.connected === before);
      expect(state.crew.get(hostSeatId)).toMatchObject({ role: 'engineer', isBot: !before });
      expect(state.crew.size).toBe(2);
      if (before) {
        expect(state.crew.get(hostSeatId)?.playerId).toBe(playerId);
        expect(room.clients).toHaveLength(2);
      } else {
        expect(state.crew.get(hostSeatId)?.playerId).not.toBe(playerId);
        expect(room.clients).toHaveLength(1);
        const afterTakeover = room.state.toJSON();
        if (!actionGeneration) throw new Error('Expected the expired host action generation');
        expect(await sendAction(guest, {
          scope: 'round', roundId, requestId: 'former-host', actionGeneration,
          intent: { kind: 'request-coordinated-repair' },
        })).toMatchObject({ result: 'rejected', code: 'seat-not-eligible' });
        expect(room.state.toJSON()).toEqual(afterTakeover);
        await guest.leave();
        await vi.waitFor(() => expect(matchMaker.getLocalRoomById(host.roomId)).toBeUndefined());
        expect(timer.active).toBe(false);
      }
    } finally {
      attempt.socket.close(CloseCode.CONSENTED);
    }
  } finally {
    clock.mockRestore();
    await harness.close();
  }
});

it('allows exactly one held host reconnect and rejects invalid, cross-room and consumed credentials', async () => {
  const harness = await startMultiplayerHarness({});
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const observer = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const other = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    await waitForRoomState(other, (state) => state.crew?.size === 1);
    const room = productionRoom(host);
    const hostSeat = room.state.hostSeatId!;
    expect(await lobby(host, { kind: 'select-role', role: 'engineer' })).toMatchObject({ result: 'accepted' });
    expect(await lobby(host, { kind: 'set-ready', ready: true })).toMatchObject({ result: 'accepted' });
    const originalHost = room.state.crew.get(hostSeat)!.toJSON();
    const credential = host.reconnectionToken.split(':')[1]!;
    const url = new URL(host.connection.url!);
    const wrongRoom = new URL(other.connection.url!);
    const publicState = JSON.stringify(room.state.toJSON());
    expect(publicState.includes(credential) || publicState.includes(host.sessionId)).toBe(false);
    expect(await attemptReconnect(url, credential).joined).toBe(false);
    await expect(new Client(harness.origin).reconnect(host.reconnectionToken)).rejects.toMatchObject({ code: 403 });
    expect(room.state.crew.get(hostSeat)?.connected).toBe(true);

    drop(room, host);
    drop(productionRoom(other), other);
    await waitForRoomState(observer, (state) => state.crew?.get(hostSeat)?.connected === false);
    await vi.waitFor(() => expect(productionRoom(other).clients).toHaveLength(0));
    expect(await attemptReconnect(wrongRoom, credential).joined).toBe(false);
    expect(await attemptReconnect(url, '00000000-0000-4000-8000-000000000000').joined).toBe(false);
    const attempts = [attemptReconnect(url, credential), attemptReconnect(url, credential)];
    try {
      const results = await Promise.all(attempts.map(({ joined }) => joined));
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(attempts[results.indexOf(true)]?.socket.protocol).toBe(RECONNECT_SUBPROTOCOL);
      const restored = await waitForRoomState(observer, (state) => state.crew?.get(hostSeat)?.connected === true);
      expect(restored.hostSeatId).toBe(hostSeat);
      expect(restored.crew.get(hostSeat)?.toJSON()).toEqual({ ...originalHost, ready: false });
      expect(restored.crew.size).toBe(2);
      expect(room.clients).toHaveLength(2);
      const replacement = room.clients.get(host.sessionId);
      if (!(replacement instanceof WebSocketClient)) throw new Error('Expected the restored host WebSocket');
      expect(room.isHost(replacement)).toBe(true);
      const rotated = replacement.reconnectionToken;
      expect(rotated === credential).toBe(false);
      expect(await attemptReconnect(url, credential).joined).toBe(false);
      replacement.ref.terminate();
      await waitForRoomState(observer, (state) => state.crew?.get(hostSeat)?.connected === false);
      expect(await attemptReconnect(url, credential).joined).toBe(false);
      const next = attemptReconnect(url, rotated);
      attempts.push(next);
      expect(await next.joined).toBe(true);
      const restoredAgain = await waitForRoomState(observer, (state) => state.crew.get(hostSeat)?.connected === true);
      expect(restoredAgain.hostSeatId).toBe(hostSeat);
      expect(restoredAgain.crew.get(hostSeat)?.toJSON()).toEqual({ ...originalHost, ready: false });
    } finally {
      for (const { socket } of attempts) socket.close(CloseCode.CONSENTED);
    }
    await waitForRoomState(observer, (state) => state.crew?.size === 1 && state.hostSeatId !== hostSeat);
  } finally {
    await harness.close();
  }
});

it.each([false, true])('rejects credentials at the deadline and transfers host authority (guest held: %s)', async (holdGuest) => {
  const harness = await startMultiplayerHarness({});
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const room = productionRoom(host);
    const hostSeat = room.state.hostSeatId!;
    await waitForRoomState(host, (state) => state.crew?.size === 2);
    const guestSeat = [...room.state.crew.keys()].find((id) => id !== hostSeat);
    const url = new URL(host.connection.url!);
    const credential = host.reconnectionToken.split(':')[1]!;
    drop(room, host);
    await waitForRoomState(guest, (state) => state.crew?.get(hostSeat)?.connected === false);
    if (holdGuest) {
      now = 1;
      drop(room, guest);
      await vi.waitFor(() => expect(room.clients).toHaveLength(0));
    }
    room.patchRate = null;
    now = DISCONNECTED_SEAT_GRACE_MS;
    expect(await attemptReconnect(url, credential).joined).toBe(false);
    room.onBeforePatch();
    expect(room.state.crew.has(hostSeat)).toBe(false);
    expect(room.state.hostSeatId).toBe(holdGuest ? undefined : guestSeat);
    expect(await attemptReconnect(url, credential).joined).toBe(false);
    if (holdGuest) {
      const restored = attemptReconnect(new URL(guest.connection.url!), guest.reconnectionToken.split(':')[1]!);
      try {
        expect(await restored.joined).toBe(true);
        expect(room.state.hostSeatId).toBe(guestSeat);
      } finally {
        restored.socket.close(CloseCode.CONSENTED);
      }
    }
  } finally {
    clock.mockRestore();
    await harness.close();
  }
});

it('keeps an active-round hold and its deadline when the host replays', async () => {
  const harness = await startMultiplayerHarness({});
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, { ...compatible, crewSize: 2 });
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const room = productionRoom(host);
    vi.spyOn(room.clock, 'tick').mockImplementation(() => {});
    const scheduler = vi.spyOn(room.clock, 'setInterval');
    for (const [client, role] of [[host, 'engineer'], [guest, 'operator']] as const) {
      expect(await lobby(client, { kind: 'select-role', role })).toMatchObject({ result: 'accepted' });
      expect(await lobby(client, { kind: 'set-ready', ready: true })).toMatchObject({ result: 'accepted' });
    }
    expect(await lobby(host, { kind: 'launch-round' })).toMatchObject({ result: 'accepted' });
    const timer = scheduler.mock.results[0]?.value;
    const roundId = room.state.roundId;
    if (!timer || !roundId) throw new Error('Expected an active round');
    drop(room, guest);
    await waitForRoomState(host, (state) => [...state.crew.values()].some((seat) => !seat.connected));
    for (let tick = 0; tick < 180 && timer.active; tick++) timer.tick(1_000);
    await waitForRoomState(host, (state) => state.phase === 'ended');
    now = DISCONNECTED_SEAT_GRACE_MS - 1;
    expect(await lobby(host, { kind: 'replay', roundId })).toMatchObject({ result: 'accepted' });
    await waitForRoomState(host, (state) => state.phase === 'lobby' && state.crew?.size === 2);
    await expect(harness.joinRoom(host.roomId)).rejects.toMatchObject({ code: ROOM_FULL_MATCHMAKE_CODE });
    now++;
    const replacement = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    await waitForRoomState(replacement, (state) => state.crew?.size === 2 && [...state.crew.values()].every((seat) => seat.connected));
  } finally {
    clock.mockRestore();
    await harness.close();
  }
});

it.each([true, false])('continues an active round during a hold and cleans up on shutdown (expire first: %s)', async (expireFirst) => {
  const harness = await startMultiplayerHarness({});
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, { ...compatible, crewSize: 2 });
    const room = productionRoom(host);
    vi.spyOn(room.clock, 'tick').mockImplementation(() => {});
    const scheduler = vi.spyOn(room.clock, 'setInterval');
    expect(await lobby(host, { kind: 'select-role', role: 'engineer' })).toMatchObject({ result: 'accepted' });
    expect(await lobby(host, { kind: 'set-ready', ready: true })).toMatchObject({ result: 'accepted' });
    expect(await lobby(host, { kind: 'launch-round' })).toMatchObject({ result: 'accepted' });
    const timer = scheduler.mock.results[0]?.value;
    if (!timer) throw new Error('Expected a round timer');
    const seat = room.state.hostSeatId!;
    const roundId = room.state.roundId;
    const socket = drop(room, host);
    await vi.waitFor(() => expect(room.state.crew.get(seat)?.connected).toBe(false));
    expect(room.isHost(socket)).toBe(false);
    timer.tick(1_000);
    expect(room.state).toMatchObject({ roundId, phase: 'active', elapsedTicks: 1 });
    expect(room.state.crew.get(seat)).toMatchObject({ connected: false, role: 'engineer' });
    if (expireFirst) {
      now = DISCONNECTED_SEAT_GRACE_MS;
      room.onBeforePatch();
      expect(room.state.crew.has(seat)).toBe(false);
      expect(room.state.hostSeatId).toBeUndefined();
    }
    await harness.stopServer();
    expect(timer.active).toBe(false);
    expect(room.clock.running).toBe(false);
    expect(matchMaker.getLocalRoomById(host.roomId)).toBeUndefined();
    now = DISCONNECTED_SEAT_GRACE_MS;
    const disposed = room.state.toJSON();
    room.onBeforePatch();
    expect(room.state.toJSON()).toEqual(disposed);
  } finally {
    clock.mockRestore();
    await harness.close();
  }
});
