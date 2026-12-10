import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import type { Duplex } from 'node:stream';
import { matchMaker } from '@colyseus/core';
import { Room } from '@colyseus/sdk';
import { expect, it, vi } from 'vitest';
import { MULTIPLAYER_PROTOCOL_VERSION, REACTOR_RESCUE_ROOM } from '../../shared/src/multiplayer.ts';
import { parseSmokeArguments, parseSmokeOrigin, runDeploymentSmoke } from './deployment-smoke.ts';
import { createMultiplayerServer } from './http.ts';
import { LOBBY_EXPIRATION_MS, ReactorRescueRoom } from './reactor-rescue-room.ts';

const limits = { requestMs: 1_000, connectMs: 1_000, wakeMs: 1_000, overallMs: 5_000, cleanupMs: 1_000, retryDelaysMs: [0, 0] };
const serveClient: RequestListener = (request, response) => {
  if (request.url === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html' })
      .end('<title>Reactor Rescue</title><link rel="stylesheet" href="/assets/test.css"><script src="/assets/test.js"></script>');
  } else if (request.url === '/assets/test.js') {
    response.writeHead(200, { 'Content-Type': 'text/javascript' }).end('export {};');
  } else if (request.url === '/assets/test.css') {
    response.writeHead(200, { 'Content-Type': 'text/css' }).end('body {}');
  } else {
    response.writeHead(404).end();
  }
};

function origin(server: ReturnType<typeof createServer>) {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected local test listener');
  return parseSmokeOrigin(`http://127.0.0.1:${address.port}`);
}

it('requires a clean HTTPS origin for deployed targets', () => {
  expect(parseSmokeOrigin('https://example.test/').origin).toBe('https://example.test');
  for (const invalid of [undefined, 'http://example.test', 'https://user:pass@example.test', 'https://example.test/play',
    'https://example.test/?x=1', 'https://example.test/#local']) {
    expect(() => parseSmokeOrigin(invalid)).toThrow('Supply an HTTPS origin');
  }
  expect(parseSmokeArguments(['https://example.test']).protocolVersion).toBe(MULTIPLAYER_PROTOCOL_VERSION);
  expect(parseSmokeArguments(['https://example.test', '--protocol-version', '1']).protocolVersion).toBe(1);
  expect(() => parseSmokeArguments(['https://example.test', '--protocol-version', '0'])).toThrow('positive integer');
});

it.each(['normal', 'bad invite', 'stalled leave'] as const)('leaves the production test room with %s', async (scenario) => {
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  const server = createMultiplayerServer(serveClient, () => now);
  const rooms: ReactorRescueRoom[] = [];
  const badInvite = scenario === 'bad invite';
  const leave = scenario === 'stalled leave'
    ? vi.spyOn(Room.prototype, 'leave').mockImplementationOnce(() => new Promise<number>(() => {}))
    : undefined;
  const onJoin = ReactorRescueRoom.prototype.onJoin;
  const joined = vi.spyOn(ReactorRescueRoom.prototype, 'onJoin').mockImplementation(function (this: ReactorRescueRoom, client, options) {
    onJoin.call(this, client, options);
    if (!rooms.includes(this)) rooms.push(this);
    if (badInvite) this.state.roomCode = 'BAD';
  });
  try {
    await server.listen(0, '127.0.0.1');
    const lines: string[] = [];
    expect(await runDeploymentSmoke(origin(server.httpServer), (line) => lines.push(line), limits)).toBe(!badInvite);
    expect(lines).toContain('PASS Close smoke clients');
    expect(rooms).toHaveLength(1);
    if (badInvite) {
      expect(lines).toContain('FAIL [application] Room-code lookup. The room published an invalid invite code.');
      expect(joined).toHaveBeenCalledTimes(1);
    } else {
      expect(lines).toEqual([
        'PASS GET /health', 'PASS Homepage', 'PASS JavaScript asset', 'PASS CSS asset',
        'PASS Create room over WS', 'PASS Room-code lookup', 'PASS Join by room code over WS',
        'PASS Distinct identities and synchronized authoritative action',
        ...(leave ? ['NOTE [cleanup] Used a consented WebSocket close after the SDK leave deadline.'] : []),
        'PASS Close smoke clients',
      ]);
      expect(joined).toHaveBeenCalledTimes(2);
    }
    const room = rooms[0]!;
    await vi.waitFor(() => {
      expect(room.clients).toHaveLength(0);
      expect(room.state.crew.size).toBe(0);
    });
    now += LOBBY_EXPIRATION_MS;
    await vi.waitFor(() => expect(matchMaker.getLocalRoomById(room.roomId)).toBeUndefined());
  } finally {
    leave?.mockRestore();
    joined.mockRestore();
    clock.mockRestore();
    await server.stop();
  }
});

it.each(['hosting', 'protocol', 'transport', 'handshake timeout'] as const)('reports a %s failure with bounded retry and no room replay', async (failure) => {
  let healthAttempts = 0;
  let reservations = 0;
  const upgrades: Duplex[] = [];
  const server = createServer((request, response) => {
    if (request.url === '/health') {
      healthAttempts++;
      if (failure === 'hosting' || healthAttempts === 1) response.writeHead(503).end();
      else response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"ok"}');
    } else if (request.method === 'POST') {
      reservations++;
      const headers = { 'Content-Type': 'application/json' };
      if (failure === 'protocol') response.writeHead(409, headers).end('{"error":"protocol-incompatible"}');
      else response.writeHead(200, headers).end(JSON.stringify({
        roomId: 'room', processId: 'process', sessionId: 'private-test-session', name: REACTOR_RESCUE_ROOM,
      }));
    } else {
      serveClient(request, response);
    }
  });
  server.on('upgrade', (_request, socket) => {
    upgrades.push(socket);
    if (failure !== 'handshake timeout') {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const lines: string[] = [];
    expect(await runDeploymentSmoke(origin(server), (line) => lines.push(line), limits)).toBe(false);
    const layer = failure === 'handshake timeout' ? 'transport' : failure;
    expect(lines.some((line) => line.startsWith(`FAIL [${layer}]`))).toBe(true);
    expect(lines[0]).toContain('RETRY [hosting]');
    expect(healthAttempts).toBe(failure === 'hosting' ? 3 : 2);
    expect(reservations).toBe(failure === 'hosting' ? 0 : 1);
    expect(lines.join('\n')).not.toContain('private-test-session');
    if (failure === 'protocol') expect(lines.join('\n')).toContain(`protocol ${MULTIPLAYER_PROTOCOL_VERSION}`);
    if (failure === 'handshake timeout') {
      expect(upgrades).toHaveLength(1);
      expect(lines).toContain('PASS Close smoke clients');
    }
  } finally {
    for (const socket of upgrades) socket.destroy();
    const closed = once(server, 'close');
    server.close();
    await closed;
  }
});
