import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@colyseus/sdk';
import { build } from 'vite';
import { expect, it } from 'vitest';
import { MULTIPLAYER_PROTOCOL_VERSION, REACTOR_RESCUE_ROOM } from '../../shared/src/multiplayer.ts';
import { waitForRoomState } from '../test/multiplayer-harness.ts';
import { createMultiplayerServer } from './http.ts';
import { loadProductionClient } from './production-client.ts';
import type { SynchronizedRoomState } from './room-state.ts';

it('serves the Vite build and admits two clients from the same origin', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reactor-client-'));
  try {
    await build({ logLevel: 'silent', build: { outDir: directory } });
    const server = createMultiplayerServer(await loadProductionClient(directory));
    try {
      await server.listen(0, '127.0.0.1');
      const address = server.httpServer.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP address');
      const origin = `http://127.0.0.1:${address.port}`;
      const request = (path: string, init?: RequestInit) =>
        fetch(origin + path, { signal: AbortSignal.timeout(3_000), ...init });
      const page = await request('/');
      expect(page.status).toBe(200);
      expect(page.headers.get('content-type')).toContain('text/html');
      const html = await page.text();
      for (const [pattern, type] of [
        [/src="(\/assets\/[^"]+\.js)"/, 'text/javascript'],
        [/href="(\/assets\/[^"]+\.css)"/, 'text/css'],
      ] as const) {
        const path = pattern.exec(html)?.[1];
        if (!path) throw new Error('Expected built asset in index.html');
        const asset = await request(path);
        expect(asset.status).toBe(200);
        expect(asset.headers.get('content-type')).toContain(type);
        expect((await asset.arrayBuffer()).byteLength).toBeGreaterThan(0);
      }
      const direct = await request('/crew', { headers: { Accept: 'text/html' } });
      expect(direct.status).toBe(200);
      await expect(direct.text()).resolves.toBe(html);
      expect((await request('/assets/missing.js', { headers: { Accept: 'text/html' } })).status).toBe(404);
      const health = await request('/health');
      expect(health.status).toBe(200);
      await expect(health.json()).resolves.toEqual({ status: 'ok' });

      const options = { protocolVersion: MULTIPLAYER_PROTOCOL_VERSION };
      const host = await new Client(origin).create<SynchronizedRoomState>(REACTOR_RESCUE_ROOM, options);
      const { roomCode } = await waitForRoomState(host, (state) => Boolean(state.roomCode));
      const invite = await request(`/?invite=${roomCode}`);
      expect(invite.status).toBe(200);
      await expect(invite.text()).resolves.toBe(html);
      const lookup = await request(`/room-code?code=${roomCode}`);
      expect(lookup.status).toBe(200);
      const { roomId } = await lookup.json() as { roomId: string };
      expect(roomId).toBe(host.roomId);
      const guest = await new Client(origin).joinById<SynchronizedRoomState>(roomId, options);
      expect(guest.connection.isOpen).toBe(true);
      await waitForRoomState(host, (state) => state.crew.size === 2);
      await guest.leave();
      await host.leave();
    } finally {
      await server.stop();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);
