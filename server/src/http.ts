import { once, setMaxListeners } from 'node:events';
import { createServer, type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http';
import { createRouter, matchMaker, Server, ServerError } from '@colyseus/core';
import { HEALTH_PATH } from '../../shared/src/health.ts';
import { ADMISSION_UNAVAILABLE_MATCHMAKE_CODE, REACTOR_RESCUE_ROOM, RECONNECT_SUBPROTOCOL } from '../../shared/src/multiplayer.ts';
import { ROOM_CODE_PATH } from '../../shared/src/room-code.ts';
import { ReactorRescueRoom } from './reactor-rescue-room.ts';
import { ReconnectionTransport } from './reconnection-transport.ts';
import { RoomCodes } from './room-codes.ts';
import {
  AdmissionTraffic, MATCHMAKING_BODY_TIMEOUT_MS, MAX_MATCHMAKING_BODY_BYTES,
  MAX_MULTIPLAYER_MESSAGE_BYTES, MAX_PENDING_ADMISSIONS_PER_PEER,
} from './traffic-limits.ts';

const HTTP_SHUTDOWN_GRACE_MS = 5_000;

function requestPath(url: string | undefined) {
  return url?.split('?', 1)[0];
}

const handleHttpRequest: RequestListener = (request, response) => {
  if (requestPath(request.url) !== HEALTH_PATH) {
    response.writeHead(404).end();
    return;
  }

  if (request.method !== 'GET') {
    response.writeHead(405, { Allow: 'GET' }).end();
    return;
  }

  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify({ status: 'ok' }));
};

function readMatchmakingBody(request: IncomingMessage, shutdownSignal: AbortSignal) {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    const timeout = setTimeout(() => fail(408, 'request-timeout'), MATCHMAKING_BODY_TIMEOUT_MS);
    function finish() {
      clearTimeout(timeout);
      request.removeListener('data', read);
      request.removeListener('end', end);
      request.removeListener('close', closed);
      shutdownSignal.removeEventListener('abort', abort);
    }
    function fail(code: number, message: string) {
      finish();
      request.pause();
      reject(new ServerError(code, message));
    }
    function read(chunk: Buffer) {
      bytes += chunk.length;
      if (bytes > MAX_MATCHMAKING_BODY_BYTES) {
        fail(413, 'payload-too-large');
      } else {
        chunks.push(chunk);
      }
    }
    function end() {
      finish();
      resolve(Buffer.concat(chunks, bytes));
    }
    function closed() {
      fail(400, 'invalid-payload');
    }
    function abort() {
      fail(503, 'admission-unavailable');
    }
    request.on('data', read).once('end', end).once('close', closed).once('error', closed);
    shutdownSignal.addEventListener('abort', abort, { once: true });
    if (shutdownSignal.aborted) abort();
  });
}

function rejectAdmission(response: ServerResponse, code: number, error: string) {
  if (response.destroyed) return;
  response.writeHead(code, {
    Connection: 'close',
    'Content-Type': 'application/json',
    ...(code === 429 ? { 'Retry-After': '1' } : {}),
  }).end(JSON.stringify({ code, error }));
}

async function reserveReactorSeat(request: Request) {
  if (request.method !== 'POST') return;
  const path = new URL(request.url).pathname;
  if (path.startsWith('/matchmake/reconnect/')) {
    return Response.json({ code: 403, error: 'reconnection-unavailable' }, { status: 403 });
  }
  const roomId = /^\/matchmake\/joinById\/([\w-]+)$/.exec(path)?.[1];
  if (!roomId) return;
  const room = matchMaker.getLocalRoomById(roomId);
  if (!(room instanceof ReactorRescueRoom)) return;

  let options;
  try {
    options = await request.json();
  } catch {
    return Response.json({ code: 400, error: 'invalid-payload' }, { status: 400 });
  }

  try {
    await ReactorRescueRoom.onAuth('', options);
    if (request.signal.aborted) throw new ServerError(503, 'admission-unavailable');
    // Let Colyseus release expired holds before the synchronous admission check.
    room.expireDisconnectedSeats();
    const listing = await matchMaker.driver.findOne({ roomId });
    if (request.signal.aborted) throw new ServerError(503, 'admission-unavailable');
    if (!listing || matchMaker.getLocalRoomById(roomId) !== room) {
      throw new ServerError(ADMISSION_UNAVAILABLE_MATCHMAKE_CODE, 'admission-unavailable');
    }
    // Reserve immediately after checking the live room, before yielding to another join.
    room.checkAdmission();
    return Response.json(await matchMaker.reserveSeatFor(listing, options));
  } catch (error) {
    const status = error instanceof ServerError ? error.code : 500;
    return Response.json({ code: status, error: error instanceof ServerError ? error.message : 'unexpected-server-error' }, { status });
  }
}

export function createMultiplayerServer(serveClient?: RequestListener, trafficNow = () => performance.now()) {
  const httpServer = createServer(handleHttpRequest);
  const roomCodes = new RoomCodes();
  const httpTraffic = new AdmissionTraffic();
  const socketTraffic = new AdmissionTraffic();
  const stopAdmissions = new AbortController();
  // Admission limits already bound the number of readers using this signal.
  setMaxListeners(0, stopAdmissions.signal);
  const pendingAdmissions = new Set<Promise<void>>();
  let starting: Promise<void> | undefined;
  let shutdown: Promise<void> | undefined;
  const transport = new ReconnectionTransport({
    server: httpServer,
    maxPayload: MAX_MULTIPLAYER_MESSAGE_BYTES,
    handleProtocols: (protocols) => protocols.has(RECONNECT_SUBPROTOCOL) ? RECONNECT_SUBPROTOCOL : false,
    beforeUpgrade: (request) => {
      if (stopAdmissions.signal.aborted) return new Response(null, { status: 503 });
      if (new URL(request.url, 'http://server').searchParams.has('reconnectionToken')) {
        return new Response(null, { status: 403 });
      }
    },
  }, socketTraffic, trafficNow);
  const gameServer = new Server({
    transport,
    gracefullyShutdown: false,
    greet: false,
  });
  gameServer.router = createRouter({}, { onRequest: reserveReactorSeat });
  gameServer.define(REACTOR_RESCUE_ROOM, class extends ReactorRescueRoom {
    static override async onAuth(token: string, options: unknown) {
      if (stopAdmissions.signal.aborted) throw new ServerError(503, 'admission-unavailable');
      return super.onAuth(token, options);
    }

    constructor() {
      super(roomCodes, trafficNow);
    }
  });

  const resolveRoomCode: RequestListener = (request, response) => {
    if (request.method !== 'GET') {
      response.writeHead(405, { Allow: 'GET' }).end();
      return;
    }
    if (!httpTraffic.take(request.socket.remoteAddress, trafficNow())) {
      response.setHeader('Access-Control-Allow-Origin', '*');
      rejectAdmission(response, 429, 'rate-limited');
      return;
    }

    const query = request.url?.slice(ROOM_CODE_PATH.length);
    const code = new URLSearchParams(query).get('code') ?? '';
    let result = roomCodes.resolve(code);
    if (result.roomId) {
      const room = matchMaker.getLocalRoomById(result.roomId);
      if (room instanceof ReactorRescueRoom && room.expireLobbyIfDue()) {
        result = roomCodes.resolve(code);
      }
    }
    const status = 'roomId' in result ? 200 : result.error === 'invalid-room-code' ? 400 : 404;
    response.writeHead(status, {
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
    });
    response.end(JSON.stringify(result));
  };

  async function handleMatchmakingPost(request: IncomingMessage, response: ServerResponse) {
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
    const controller = matchMaker.controller;
    for (const [name, value] of Object.entries({ ...controller.DEFAULT_CORS_HEADERS, ...controller.getCorsHeaders(headers) })) {
      response.setHeader(name, value);
    }
    const peer = httpTraffic.take(request.socket.remoteAddress, trafficNow());
    if (!peer || peer.pending >= MAX_PENDING_ADMISSIONS_PER_PEER) {
      rejectAdmission(response, 429, 'rate-limited');
      return;
    }
    if (Number(request.headers['content-length']) > MAX_MATCHMAKING_BODY_BYTES) {
      rejectAdmission(response, 413, 'payload-too-large');
      return;
    }
    peer.pending++;
    try {
      const body = await readMatchmakingBody(request, stopAdmissions.signal);
      if (response.destroyed || stopAdmissions.signal.aborted) {
        rejectAdmission(response, 503, 'admission-unavailable');
        return;
      }
      const url = new URL(`http://localhost${request.url}`);
      const result: Response = await gameServer.router.handler(new Request(url, {
        method: 'POST', headers, body: new TextDecoder('utf-8', { fatal: true }).decode(body), signal: stopAdmissions.signal,
      }));
      const payload = Buffer.from(await result.arrayBuffer());
      if (response.destroyed) return;
      if (stopAdmissions.signal.aborted) {
        rejectAdmission(response, 503, 'admission-unavailable');
        return;
      }
      result.headers.forEach((value, name) => response.setHeader(name, value));
      response.setHeader('Content-Length', payload.length);
      response.writeHead(result.status).end(payload);
    } catch (error) {
      if (error instanceof ServerError) rejectAdmission(response, error.code, error.message);
      else rejectAdmission(response, 400, 'invalid-payload');
    } finally {
      peer.pending--;
    }
  }

  async function bind(port: number, host: string) {
    await Promise.all([once(httpServer, 'listening'), gameServer.listen(port, host)]);

    // Colyseus prepends its router on startup. Dispatch each request once
    // so its default routes cannot change the existing HTTP responses.
    const listeners = httpServer.listeners('request') as RequestListener[];
    const matchmaking = listeners.find((listener) => listener !== handleHttpRequest);
    if (listeners.length !== 2 || !matchmaking || !listeners.includes(handleHttpRequest)) {
      throw new Error('Expected one Colyseus request handler on the shared HTTP server');
    }
    httpServer.removeListener('request', matchmaking);
    httpServer.removeListener('request', handleHttpRequest);
    httpServer.on('request', (request, response) => {
      const path = requestPath(request.url);
      if (stopAdmissions.signal.aborted) {
        response.writeHead(503, { Connection: 'close' }).end();
      } else if (path === ROOM_CODE_PATH) {
        resolveRoomCode(request, response);
      } else if (path?.startsWith('/matchmake/') && request.method === 'POST') {
        const admission = handleMatchmakingPost(request, response);
        pendingAdmissions.add(admission);
        void admission.then(
          () => pendingAdmissions.delete(admission),
          () => {
            pendingAdmissions.delete(admission);
            response.destroy();
          },
        );
      } else if (path?.startsWith('/matchmake/')) {
        matchmaking.call(httpServer, request, response);
      } else if (path === HEALTH_PATH || !serveClient) {
        handleHttpRequest(request, response);
      } else {
        serveClient(request, response);
      }
    });
  }

  function listen(port: number, host: string) {
    if (stopAdmissions.signal.aborted) return Promise.reject(new Error('The multiplayer server is stopping'));
    return starting ??= bind(port, host);
  }

  function stop() {
    stopAdmissions.abort();
    return shutdown ??= (async () => {
      // If a stop arrived while binding, wait for startup to settle.
      await starting?.catch(() => {});
      const closed = httpServer.listening
        ? new Promise<void>((resolve, reject) => {
          const deadline = setTimeout(() => httpServer.closeAllConnections(), HTTP_SHUTDOWN_GRACE_MS);
          httpServer.close((error) => {
            clearTimeout(deadline);
            if (error) reject(error);
            else resolve();
          });
        })
        : Promise.resolve();
      const dispose = async () => {
        // A request already in the router might still be publishing a room.
        // Settle those requests before Colyseus takes its inventory of rooms.
        await Promise.allSettled(pendingAdmissions);
        await gameServer.gracefullyShutdown(false);
        await transport.shutdown();
      };
      const results = await Promise.allSettled([closed, dispose()]);
      gameServer.removeRoomType(REACTOR_RESCUE_ROOM);
      httpTraffic.clear();
      socketTraffic.clear();
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
      }
    })();
  }

  return { httpServer, gameServer, listen, stop };
}
