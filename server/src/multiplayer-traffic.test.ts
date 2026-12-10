import { once } from 'node:events';
import { request, type ClientRequest, type IncomingMessage } from 'node:http';
import { matchMaker } from '@colyseus/core';
import { Client, type Room } from '@colyseus/sdk';
import { expect, it, vi } from 'vitest';
import { dropForNavigation, recoverRoom } from '../../client/src/recovery-transport.ts';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ACTION_MESSAGE, MULTIPLAYER_PROTOCOL_VERSION, REACTOR_RESCUE_ROOM, YOUR_SEAT_MESSAGE,
  type ActionAcknowledgement,
} from '../../shared/src/multiplayer.ts';
import { startMultiplayerHarness, waitForRoomState } from '../test/multiplayer-harness.ts';
import { createMultiplayerServer } from './http.ts';
import { ReactorRescueRoom } from './reactor-rescue-room.ts';
import type { SynchronizedRoomState } from './room-state.ts';
import {
  ACTION_BURST, ACTIONS_PER_SECOND, MAX_MATCHMAKING_BODY_BYTES, MAX_MULTIPLAYER_MESSAGE_BYTES,
  MAX_PENDING_ADMISSIONS_PER_PEER,
} from './traffic-limits.ts';

type CrewClient = Room<unknown, SynchronizedRoomState>;

const nameAction = (requestId: string, displayName: string) => ({
  scope: 'lobby', requestId, intent: { kind: 'set-display-name', displayName },
});

async function send(client: CrewClient, ...payloads: unknown[]) {
  const replies: ActionAcknowledgement[] = [];
  const unsubscribe = client.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (ack) => replies.push(ack));
  try {
    for (const payload of payloads) client.send(ACTION_MESSAGE, payload);
    await vi.waitFor(() => expect(replies).toHaveLength(payloads.length));
    return replies;
  } finally {
    unsubscribe();
  }
}

it('charges malformed and duplicate actions, preserves the budget on reconnect, and isolates clients', async () => {
  let now = 0;
  const harness = await startMultiplayerHarness({}, () => now);
  let restored: CrewClient | undefined;
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    const serverRoom = matchMaker.getLocalRoomById(host.roomId);
    if (!(serverRoom instanceof ReactorRescueRoom)) throw new Error('Expected the production room');
    const guestSeat = [...serverRoom.state.crew.keys()].find((id) => id !== serverRoom.state.hostSeatId)!;
    const duplicate = nameAction('duplicate', 'Guest');
    const malformed = { scope: 'lobby', requestId: 'malformed', intent: ['set-display-name'] };
    expect(await send(guest, malformed)).toMatchObject([{ code: 'invalid-payload' }]);
    for (let index = 1; index < ACTION_BURST; index += 5) {
      const batch = Array.from({ length: Math.min(5, ACTION_BURST - index) }, () => duplicate);
      expect(await send(guest, ...batch)).toMatchObject(batch.map(() => ({ result: 'accepted' })));
    }

    const processId = new URL(guest.connection.url!).pathname.split('/').at(-2)!;
    const token = guest.reconnectionToken.split(':')[1]!;
    dropForNavigation(guest);
    await waitForRoomState(host, (state) => state.crew.get(guestSeat)?.connected === false);
    restored = await recoverRoom(new Client(harness.origin),
      [processId, guest.roomId, guest.sessionId, token], new AbortController().signal);
    restored.onMessage(YOUR_SEAT_MESSAGE, () => {});

    const rejected = nameAction('over-limit', 'Blocked');
    expect(await send(restored, rejected)).toMatchObject([{ code: 'rate-limited' }]);
    expect(serverRoom.state.crew.get(guestSeat)?.displayName).toBe('Guest');
    expect(await send(host, nameAction('host', 'Host'))).toMatchObject([{ result: 'accepted' }]);

    for (let second = 1; second <= 2; second++) {
      now += 1_000;
      for (let index = 0; index < ACTIONS_PER_SECOND; index++) {
        expect(await send(restored, duplicate)).toMatchObject([{ result: 'accepted' }]);
      }
      expect(await send(restored, rejected)).toMatchObject([{ code: 'rate-limited' }]);
    }

    const gone = new Promise<number>((resolve) => restored!.onLeave(resolve));
    restored.send(ACTION_MESSAGE, rejected);
    await expect(gone).resolves.toBeGreaterThan(1000);
    await waitForRoomState(host, (state) => !state.crew.has(guestSeat));
    const replacement = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    expect(await send(replacement, nameAction('new-seat', 'Replacement'))).toMatchObject([{ result: 'accepted' }]);
  } finally {
    if (restored?.connection.isOpen) await restored.leave();
    await harness.close();
  }
});

it('closes the sender of an oversized WebSocket message while a crew partner can continue', async () => {
  const harness = await startMultiplayerHarness({}, () => 0);
  try {
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    const guest = await harness.joinRoom<SynchronizedRoomState>(host.roomId);
    guest.reconnection.enabled = false;
    const gone = new Promise<number>((resolve) => guest.onLeave(resolve));
    guest.send(ACTION_MESSAGE, nameAction('large', 'a'.repeat(MAX_MULTIPLAYER_MESSAGE_BYTES)));
    await expect(gone).resolves.toBe(1009);
    expect(await send(host, nameAction('host', 'Host'))).toMatchObject([{ result: 'accepted' }]);
  } finally {
    await harness.close();
  }
});

it('enforces HTTP body, shape and admission limits before allocating rooms', async () => {
  let now = 0;
  const harness = await startMultiplayerHarness({}, () => now);
  try {
    const url = `${harness.origin}/matchmake/create/${REACTOR_RESCUE_ROOM}`;
    const post = (body: string) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    const oversized = await post(' '.repeat(MAX_MATCHMAKING_BODY_BYTES + 1));
    expect(oversized.status).toBe(413);
    await expect(oversized.json()).resolves.toMatchObject({ error: 'payload-too-large' });
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(MAX_MATCHMAKING_BODY_BYTES));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    });
    const chunked = await fetch(url, { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
    expect(chunked.status).toBe(413);
    await expect(chunked.json()).resolves.toMatchObject({ error: 'payload-too-large' });
    const malformed = await post('{');
    expect(malformed.status).toBe(400);
    await malformed.text();
    const invalidShape = await post(JSON.stringify({ protocolVersion: MULTIPLAYER_PROTOCOL_VERSION, includeSeatId: {} }));
    expect(invalidShape.status).toBe(400);
    await expect(invalidShape.json()).resolves.toMatchObject({ error: 'invalid-payload' });

    for (let index = 4; index < 60; index++) {
      const response = await post('{');
      expect(response.status).toBe(400);
      await response.text();
    }
    const throttled = await post(JSON.stringify({ protocolVersion: MULTIPLAYER_PROTOCOL_VERSION }));
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get('retry-after')).toBe('1');
    await expect(throttled.json()).resolves.toEqual({ code: 429, error: 'rate-limited' });
    expect(await matchMaker.query({ name: REACTOR_RESCUE_ROOM })).toEqual([]);
    now += 1_000;
    const host = await harness.createRoom<SynchronizedRoomState>(REACTOR_RESCUE_ROOM);
    await waitForRoomState(host, (state) => state.crew?.size === 1);
  } finally {
    await harness.close();
  }
});

it('caps incomplete matchmaking requests and releases a slot when the sender aborts', async () => {
  const server = createMultiplayerServer(undefined, () => 0);
  const held: ClientRequest[] = [];
  const received: IncomingMessage[] = [];
  try {
    await server.listen(0, '127.0.0.1');
    const address = server.httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
    const url = `http://127.0.0.1:${address.port}/matchmake/create/${REACTOR_RESCUE_ROOM}`;
    server.httpServer.on('request', (incoming) => received.push(incoming));
    for (let index = 0; index < MAX_PENDING_ADMISSIONS_PER_PEER; index++) {
      const client = request(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': '32' },
      });
      client.on('error', () => {});
      client.write('{');
      held.push(client);
    }
    await vi.waitFor(() => expect(received).toHaveLength(MAX_PENDING_ADMISSIONS_PER_PEER));
    const post = () => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
    const rateLimited = await post();
    expect(rateLimited.status).toBe(429);
    await rateLimited.text();

    const closed = once(received[0]!, 'close').catch(() => {});
    held[0]?.destroy();
    await closed;
    const admitted = await post();
    expect(admitted.status).toBe(400);
    await admitted.text();
  } finally {
    for (const client of held) client.destroy();
    await server.stop();
  }
});
