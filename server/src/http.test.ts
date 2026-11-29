import { Room } from '@colyseus/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMultiplayerHarness } from '../test/multiplayer-harness.ts';

describe('shared HTTP and Colyseus listener', () => {
  let harness: Awaited<ReturnType<typeof startMultiplayerHarness>>;

  beforeAll(async () => {
    harness = await startMultiplayerHarness({ 'transport-smoke-test': class extends Room {} });
  });

  afterAll(async () => {
    await harness?.close();
  });

  it('returns HTTP 200 and a JSON health status', async () => {
    const response = await fetch(`${harness.origin}/health`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    await expect(response.json()).resolves.toEqual({ status: 'ok' });
  });

  it.each(['POST', 'OPTIONS'])('rejects %s and advertises GET', async (method) => {
    const response = await fetch(`${harness.origin}/health`, { method });

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
  });

  it.each(['/', '/healthcheck'])('returns HTTP 404 for %s', async (path) => {
    expect((await fetch(`${harness.origin}${path}`)).status).toBe(404);
  });

  it('connects a real Colyseus WebSocket client on the health port', async () => {
    const room = await harness.createRoom('transport-smoke-test');
    try {
      expect(room.connection.isOpen).toBe(true);
      expect(room.sessionId).not.toBe('');
      const health = await fetch(`${harness.origin}/health`);
      expect(health.status).toBe(200);
      await expect(health.json()).resolves.toEqual({ status: 'ok' });
    } finally {
      await room.leave();
    }
    expect(room.connection.isOpen).toBe(false);
  });
});
