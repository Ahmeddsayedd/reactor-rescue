import { once } from 'node:events';
import { Room } from '@colyseus/core';
import { Client } from '@colyseus/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMultiplayerServer } from './http.ts';

describe('shared HTTP and Colyseus listener', () => {
  const { httpServer, gameServer, listen } = createMultiplayerServer(false);
  let origin: string;

  beforeAll(async () => {
    gameServer.define('transport-smoke-test', class extends Room {});
    await listen(0, '127.0.0.1');
    const address = httpServer.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected the test server to bind a TCP port');
    }
    origin = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    const closed = httpServer.listening ? once(httpServer, 'close') : undefined;
    await gameServer.gracefullyShutdown(false);
    await closed;
  });

  it('returns HTTP 200 and a JSON health status', async () => {
    const response = await fetch(`${origin}/health`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    await expect(response.json()).resolves.toEqual({ status: 'ok' });
  });

  it.each(['POST', 'OPTIONS'])('rejects %s and advertises GET', async (method) => {
    const response = await fetch(`${origin}/health`, { method });

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
  });

  it.each(['/', '/healthcheck'])('returns HTTP 404 for %s', async (path) => {
    expect((await fetch(`${origin}${path}`)).status).toBe(404);
  });

  it('connects a real Colyseus WebSocket client on the health port', async () => {
    const client = new Client(origin);
    const room = await client.create('transport-smoke-test');
    try {
      expect(room.connection.isOpen).toBe(true);
      expect(room.sessionId).not.toBe('');
      const health = await fetch(`${origin}/health`);
      expect(health.status).toBe(200);
      await expect(health.json()).resolves.toEqual({ status: 'ok' });
    } finally {
      await room.leave();
    }
    expect(room.connection.isOpen).toBe(false);
  });
});
