import { matchMaker } from '@colyseus/core';
import type { Room } from '@colyseus/sdk';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ACTION_MESSAGE, ADMISSION_UNAVAILABLE_MATCHMAKE_CODE,
  MULTIPLAYER_PROTOCOL_VERSION, REACTOR_RESCUE_ROOM, ROOM_FULL_MATCHMAKE_CODE,
  type ActionAcknowledgement, type ActionRejectionCode, type LobbyIntent, type PlayerRole,
} from '../../shared/src/multiplayer.ts';
import { startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { ReactorRescueRoom } from './reactor-rescue-room.ts';
import type { SynchronizedRoomState } from './room-state.ts';

type ClientRoom = Room<unknown, SynchronizedRoomState>;
let harness: Awaited<ReturnType<typeof startMultiplayerHarness>>;

beforeEach(async () => { harness = await startMultiplayerHarness({}); });
afterEach(async () => { await harness?.close(); });

async function createLobby(crewSize: number) {
  const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, {
    crewSize, protocolVersion: MULTIPLAYER_PROTOCOL_VERSION,
  });
  const room = matchMaker.getLocalRoomById(host.roomId);
  if (!(room instanceof ReactorRescueRoom)) throw new Error('Expected a production room');
  return { host, room };
}

function join(host: ClientRoom) {
  return harness.joinRoom<SynchronizedRoomState>(host.roomId);
}

async function send(client: ClientRoom, requestId: string, ...intents: LobbyIntent[]) {
  const replies: ActionAcknowledgement[] = [];
  const unsubscribe = client.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (ack) => {
    if (ack.requestId === requestId) replies.push(ack);
  });
  try {
    for (const intent of intents) client.send(ACTION_MESSAGE, { scope: 'lobby', requestId, intent });
    await vi.waitFor(() => expect(replies).toHaveLength(intents.length));
    return replies;
  } finally {
    unsubscribe();
  }
}

async function prepare(client: ClientRoom, role: PlayerRole) {
  expect(await send(client, 'choose', { kind: 'select-role', role })).toEqual([accepted('choose')]);
  expect(await send(client, 'ready', { kind: 'set-ready', ready: true })).toEqual([accepted('ready')]);
}

const accepted = (requestId: string) => ({ scope: 'lobby', requestId, result: 'accepted' });
const rejected = (requestId: string, code: ActionRejectionCode) => ({ scope: 'lobby', requestId, result: 'rejected', code });
const launch = { kind: 'launch-round' } as const;
const addBot = { kind: 'add-bot' } as const;

async function expectConvergence(room: ReactorRescueRoom, clients: ClientRoom[]) {
  const snapshot = room.state.toJSON();
  await Promise.all(clients.map((client) => vi.waitFor(() => expect(client.state?.toJSON()).toEqual(snapshot))));
  const crew = [...room.state.crew.values()];
  const assignedRoles = crew.flatMap((seat) => seat.role ? [seat.role] : []);
  expect(crew.length).toBeLessThanOrEqual(room.state.crewSize);
  expect(new Set(assignedRoles).size).toBe(assignedRoles.length);
  expect(room.state.crew.get(room.state.hostSeatId!)).toMatchObject({ connected: true, isBot: false });
  expect(crew.filter((seat) => !seat.isBot)).toHaveLength(clients.length);
}

it('allows exactly one human or configured bot to take the final slot', async () => {
  const { host, room } = await createLobby(2);
  await prepare(host, 'technician');

  const [claims, bot] = await Promise.all([
    Promise.allSettled([join(host), join(host)]),
    send(host, 'bot', addBot),
  ]);
  const joined = claims.flatMap((claim) => claim.status === 'fulfilled' ? [claim.value] : []);
  for (const claim of claims) {
    if (claim.status === 'rejected') expect(claim.reason).toMatchObject({ code: ROOM_FULL_MATCHMAKE_CODE });
  }
  const bots = [...room.state.crew.values()].filter((seat) => seat.isBot);
  expect(joined.length + bots.length).toBe(1);
  expect(bot).toEqual(bots.length ? [accepted('bot')] : [rejected('bot', 'room-full')]);
  if (bots.length) expect(bots[0]).toMatchObject({ botOrigin: 'lobby', role: 'engineer' });
  expect(room.state.crew.get(room.state.hostSeatId!)).toMatchObject({ role: 'technician', ready: true });
  expect(room.state.phase).toBe('lobby');
  expect(room.state.crew.size).toBe(2);
  await expectConvergence(room, [host, ...joined]);
  await expect(join(host)).rejects.toMatchObject({ code: ROOM_FULL_MATCHMAKE_CODE });
});

it('releases only one slot when a bot removal overlaps two joins', async () => {
  const { host, room } = await createLobby(2);
  expect(await send(host, 'add', addBot)).toEqual([accepted('add')]);
  const botSeat = [...room.state.crew].find(([, seat]) => seat.isBot)?.[0];
  if (!botSeat) throw new Error('Expected the configured bot');

  const [claims, removal] = await Promise.all([
    Promise.allSettled([join(host), join(host)]),
    send(host, 'remove', { kind: 'remove-bot', botSeatId: botSeat }),
  ]);
  expect(removal).toEqual([accepted('remove')]);
  expect(room.state.crew.has(botSeat)).toBe(false);
  const joined = claims.flatMap((claim) => claim.status === 'fulfilled' ? [claim.value] : []);
  expect(joined.length).toBeLessThanOrEqual(1);
  for (const claim of claims) {
    if (claim.status === 'rejected') expect(claim.reason).toMatchObject({ code: ROOM_FULL_MATCHMAKE_CODE });
  }
  const guest = joined[0] ?? await join(host);
  expect(room.state.crew.size).toBe(2);
  await expectConvergence(room, [host, guest]);
});

it('keeps readiness consistent when two clients claim the same role and immediately ready up', async () => {
  const { host, room } = await createLobby(2);
  const guest = await join(host);
  const hostSeat = room.state.hostSeatId!;
  const guestSeat = [...room.state.crew.keys()].find((id) => id !== hostSeat)!;
  const claim = { kind: 'select-role', role: 'engineer' } as const;
  const ready = { kind: 'set-ready', ready: true } as const;
  const [hostClaim, hostReady, guestClaim, guestReady] = await Promise.all([
    send(host, 'host-claim', claim), send(host, 'host-ready', ready),
    send(guest, 'guest-claim', claim), send(guest, 'guest-ready', ready),
  ]);
  const hostWon = hostClaim[0]?.result === 'accepted';
  const [winner, loser] = hostWon ? ['host', 'guest'] : ['guest', 'host'];
  expect(hostWon ? [...hostClaim, ...hostReady] : [...guestClaim, ...guestReady])
    .toEqual([accepted(`${winner}-claim`), accepted(`${winner}-ready`)]);
  expect(hostWon ? [...guestClaim, ...guestReady] : [...hostClaim, ...hostReady])
    .toEqual([rejected(`${loser}-claim`, 'role-unavailable'), rejected(`${loser}-ready`, 'role-required')]);
  expect(room.state.crew.get(hostWon ? hostSeat : guestSeat)).toMatchObject({ role: 'engineer', ready: true });
  expect(room.state.crew.get(hostWon ? guestSeat : hostSeat)).toMatchObject({ role: undefined, ready: false });
  await waitForRoomState(host, (state) => state.lobbyReady === false && state.crew?.size === 2);
  await expectConvergence(room, [host, guest]);
});

it('starts exactly once when launch retries race a guest launch and readiness withdrawal', async () => {
  const { host, room } = await createLobby(3);
  const guest = await join(host);
  await prepare(host, 'engineer');
  await prepare(guest, 'operator');
  await waitForRoomState(host, (state) => state.lobbyReady);
  vi.spyOn(room.clock, 'tick').mockImplementation(() => {});
  const scheduled = vi.spyOn(room.clock, 'setInterval');

  const [hostAcks, guestLaunch, withdrawal] = await Promise.all([
    send(host, 'launch', launch, launch), send(guest, 'guest-launch', launch),
    send(guest, 'withdraw', { kind: 'set-ready', ready: false }),
  ]);
  if (withdrawal[0]?.result === 'accepted') {
    expect(guestLaunch).toEqual([rejected('guest-launch', 'host-required')]);
    expect(withdrawal).toEqual([accepted('withdraw')]);
    expect(hostAcks).toEqual([rejected('launch', 'lobby-not-ready'), rejected('launch', 'lobby-not-ready')]);
    expect(room.state.phase).toBe('lobby');
    expect(room.state.roundId).toBeUndefined();
    expect(scheduled).not.toHaveBeenCalled();
    expect(await send(guest, 'restore', { kind: 'set-ready', ready: true })).toEqual([accepted('restore')]);
    expect(await send(host, 'retry', launch)).toEqual([accepted('retry')]);
  } else {
    expect(withdrawal).toEqual([rejected('withdraw', 'wrong-phase')]);
    expect([[rejected('guest-launch', 'host-required')], [rejected('guest-launch', 'wrong-phase')]])
      .toContainEqual(guestLaunch);
    expect(hostAcks).toEqual([accepted('launch'), rejected('launch', 'wrong-phase')]);
  }

  expect(room.state).toMatchObject({ phase: 'active', roundId: expect.any(String), elapsedTicks: 0 });
  expect(room.state.crew.size).toBe(3);
  expect(scheduled).toHaveBeenCalledTimes(1);
  const active = room.state.toJSON();
  expect(await send(host, 'later', launch)).toEqual([rejected('later', 'wrong-phase')]);
  expect(scheduled).toHaveBeenCalledTimes(1);
  expect(room.state.toJSON()).toEqual(active);
  await expectConvergence(room, [host, guest]);
});

it('serializes an incoming human with launch without starting an unready or overfilled round', async () => {
  const { host, room } = await createLobby(2);
  await prepare(host, 'engineer');
  await waitForRoomState(host, (state) => state.lobbyReady);
  vi.spyOn(room.clock, 'tick').mockImplementation(() => {});
  const scheduled = vi.spyOn(room.clock, 'setInterval');

  const [entry, start] = await Promise.all([
    Promise.allSettled([join(host)]).then(([result]) => result!),
    send(host, 'launch', launch),
  ]);
  if (entry.status === 'fulfilled') {
    expect(start).toEqual([rejected('launch', 'lobby-not-ready')]);
    expect(room.state.roundId).toBeUndefined();
    expect(scheduled).not.toHaveBeenCalled();
    await waitForRoomState(entry.value, (state) => state.crew?.size === 2 && !state.lobbyReady);
    await expectConvergence(room, [host, entry.value]);
  } else {
    expect(entry.reason).toMatchObject({ code: ADMISSION_UNAVAILABLE_MATCHMAKE_CODE });
    expect(start).toEqual([accepted('launch')]);
    expect(room.state.phase).toBe('active');
    expect(room.state.crew.size).toBe(2);
    expect(scheduled).toHaveBeenCalledTimes(1);
    await expectConvergence(room, [host]);
  }
});

it('transfers host authority while remaining clients request a bot edit', async () => {
  const { host, room } = await createLobby(4);
  const successor = await join(host);
  const observer = await join(host);
  const oldHost = room.state.hostSeatId!;
  const successorSeat = [...room.state.crew.keys()][1]!;

  const [, next, other] = await Promise.all([
    host.leave(), send(successor, 'incoming-host', addBot), send(observer, 'non-host', addBot),
  ]);
  expect(other).toEqual([rejected('non-host', 'host-required')]);
  await waitForRoomState(successor, (state) => state.hostSeatId === successorSeat && !state.crew.has(oldHost));
  if (next[0]?.result === 'rejected') {
    expect(next).toEqual([rejected('incoming-host', 'host-required')]);
    expect([...room.state.crew.values()].some((seat) => seat.isBot)).toBe(false);
    expect(await send(successor, 'after-transfer', addBot)).toEqual([accepted('after-transfer')]);
  } else {
    expect(next).toEqual([accepted('incoming-host')]);
  }
  expect(room.state.crew.size).toBe(3);
  expect([...room.state.crew.values()].filter((seat) => seat.isBot)).toHaveLength(1);
  expect(room.state.phase).toBe('lobby');
  await expectConvergence(room, [successor, observer]);
});
