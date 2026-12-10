import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { request, type ClientRequest } from 'node:http';
import { fileURLToPath } from 'node:url';
import { CloseCode, matchMaker, Room } from '@colyseus/core';
import { Client } from '@colyseus/sdk';
import { expect, it, vi } from 'vitest';
import {
  ACTION_GENERATION_MESSAGE, MULTIPLAYER_PROTOCOL_VERSION, REACTOR_RESCUE_ROOM,
} from '../../shared/src/multiplayer.ts';
import { startMultiplayerHarness } from '../test/multiplayer-harness.ts';
import { createMultiplayerServer } from './http.ts';

const entry = fileURLToPath(new URL('./index.ts', import.meta.url));

it('fails startup with a clear configuration error before binding', () => {
  const child = spawnSync(process.execPath, [entry], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: 'invalid' },
    encoding: 'utf8',
    timeout: 3_000,
  });
  expect(child.status).toBe(1);
  expect(child.stderr).toContain('Server startup failed: Invalid PORT');
  expect(child.stdout).not.toContain('listening');
});

it('stops admissions immediately, then drains active rooms, clients and timers once', async () => {
  const releaseDisposal = Promise.withResolvers<void>();
  let disposalCount = 0;
  const rooms: Room[] = [];
  class ShutdownRoom extends Room {
    onCreate() {
      rooms.push(this);
      this.clock.setInterval(() => {}, 1_000);
    }

    async onDispose() {
      disposalCount++;
      await releaseDisposal.promise;
    }
  }
  const harness = await startMultiplayerHarness({ shutdown: ShutdownRoom });

  try {
    const first = await harness.createRoom('shutdown');
    const second = await harness.joinRoom(first.roomId);
    const health = await fetch(`${harness.origin}/health`);
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toEqual({ status: 'ok' });

    const stopping = harness.stopServer();
    try {
      expect(harness.stopServer()).toBe(stopping);
      await vi.waitFor(() => expect(disposalCount).toBe(1));
      await expect(fetch(`${harness.origin}/health`, { signal: AbortSignal.timeout(1_000) })).rejects.toThrow();
      await expect(harness.createRoom('shutdown')).rejects.toThrow();
    } finally {
      releaseDisposal.resolve();
      await stopping;
    }
    expect(disposalCount).toBe(1);
    expect(first.connection.isOpen).toBe(false);
    expect(second.connection.isOpen).toBe(false);
    expect(rooms[0]?.clock.running).toBe(false);
    expect(rooms[0]?.clock.delayed).toHaveLength(0);
  } finally {
    releaseDisposal.resolve();
    await harness.close();
  }
});

it('cancels incomplete admissions, drains a publishing room, and closes unattached WebSockets', async () => {
  const server = createMultiplayerServer();
  const creating = Promise.withResolvers<void>();
  const finishCreation = Promise.withResolvers<void>();
  let partial: ClientRequest | undefined;
  let socket: WebSocket | undefined;
  const publishedRooms: Room[] = [];
  let disposals = 0;
  class PublishingRoom extends Room {
    async onCreate() {
      publishedRooms.push(this);
      this.clock.setInterval(() => {}, 1_000);
      creating.resolve();
      await finishCreation.promise;
    }

    onDispose() {
      disposals++;
    }
  }
  server.gameServer.define('publishing', PublishingRoom);
  try {
    await server.listen(0, '127.0.0.1');
    const address = server.httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Expected the server listener');
    const origin = `http://127.0.0.1:${address.port}`;
    const requestReceived = once(server.httpServer, 'request');
    const partialReply = Promise.withResolvers<number | undefined>();
    partial = request(`${origin}/matchmake/create/${REACTOR_RESCUE_ROOM}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': '32' },
    }, (response) => {
      response.resume();
      partialReply.resolve(response.statusCode);
    });
    partial.on('error', partialReply.reject);
    partial.write('{');
    await requestReceived;

    const publishing = fetch(`${origin}/matchmake/create/publishing`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    await creating.promise;

    const unattached = new WebSocket(origin.replace('http:', 'ws:'));
    socket = unattached;
    const socketClosed = new Promise<number>((resolve) => {
      unattached.addEventListener('close', (event) => resolve(event.code), { once: true });
    });
    await new Promise<void>((resolve, reject) => {
      unattached.addEventListener('open', () => resolve(), { once: true });
      unattached.addEventListener('error', () => reject(new Error('WebSocket upgrade failed')), { once: true });
    });
    const before = server.stop();
    expect(server.stop()).toBe(before);
    await expect(partialReply.promise).resolves.toBe(503);
    expect(disposals).toBe(0);
    finishCreation.resolve();
    const rejected = await publishing;
    expect(rejected.status).toBe(503);
    await expect(rejected.json()).resolves.toMatchObject({ error: 'admission-unavailable' });
    await before;
    await expect(socketClosed).resolves.toBe(CloseCode.SERVER_SHUTDOWN);
    expect(server.httpServer.listening).toBe(false);
    expect(disposals).toBe(1);
    expect(publishedRooms).toHaveLength(1);
    expect(publishedRooms[0]?.clock.delayed).toHaveLength(0);
    expect(publishedRooms[0]?.clock.running).toBe(false);
    expect(await matchMaker.query({ name: 'publishing' })).toEqual([]);
  } finally {
    finishCreation.resolve();
    partial?.destroy();
    socket?.close();
    await server.stop();
    server.gameServer.removeRoomType('publishing');
  }
}, 8_000);

it.each(['SIGINT', 'SIGTERM'] as const)('the server entry point shuts down cleanly on %s', async (signal) => {
  const windows = process.platform === 'win32';
  // Windows child.kill() terminates forcibly. Deliver the same Node signal
  // event in that child over IPC so the real entry-point handler runs.
  const signalBridge = 'import process from "node:process"; process.once("message", (signal) => { process.emit(signal); process.disconnect(); });';
  const child = spawn(process.execPath, [
    ...(windows ? ['--import', `data:text/javascript,${encodeURIComponent(signalBridge)}`] : []),
    entry,
  ], {
    env: { ...process.env, HOST: '0.0.0.0', PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe', ...(windows ? ['ipc' as const] : [])],
  });
  const exited = once(child, 'exit');
  let output = '';
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });

  try {
    const listening = /HTTP and Colyseus listening at http:\/\/0\.0\.0\.0:(\d+)/;
    await vi.waitFor(() => expect(output).toMatch(listening), { timeout: 3_000 });
    const port = listening.exec(output)?.[1];
    const url = `http://127.0.0.1:${port}/health`;
    const health = await fetch(url, { signal: AbortSignal.timeout(1_000) });
    expect(health.status).toBe(200);
    await health.text();
    const room = await new Client(`http://127.0.0.1:${port}`).create(REACTOR_RESCUE_ROOM, {
      protocolVersion: MULTIPLAYER_PROTOCOL_VERSION,
    });
    room.reconnection.enabled = false;
    room.onMessage(ACTION_GENERATION_MESSAGE, () => {});
    await vi.waitFor(() => expect(room.state?.roomCode).toEqual(expect.any(String)));
    const credential = room.reconnectionToken.split(':')[1]!;
    expect(credential).toHaveLength(36);
    const socketClosed = new Promise<number>((resolve) => room.onLeave(resolve));

    if (windows) child.send(signal);
    else expect(child.kill(signal)).toBe(true);
    await vi.waitFor(() => expect(child.exitCode).toBe(0), { timeout: 3_000 });
    await expect(exited).resolves.toEqual([0, null]);
    await expect(socketClosed).resolves.toBe(CloseCode.SERVER_SHUTDOWN);
    expect(output).toContain('HTTP and Colyseus shut down');
    expect(output.includes(credential) || output.includes(room.sessionId)).toBe(false);
    await expect(fetch(url, { signal: AbortSignal.timeout(1_000) })).rejects.toThrow();
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  }
}, 8_000);
