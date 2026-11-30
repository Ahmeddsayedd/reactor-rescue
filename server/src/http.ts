import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { Server } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { HEALTH_PATH } from '../../shared/src/health.ts';
import { REACTOR_RESCUE_ROOM } from '../../shared/src/multiplayer.ts';
import { ROOM_CODE_PATH } from '../../shared/src/room-code.ts';
import { ReactorRescueRoom } from './reactor-rescue-room.ts';
import { RoomCodes } from './room-codes.ts';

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

export function createMultiplayerServer() {
  const httpServer = createServer(handleHttpRequest);
  const roomCodes = new RoomCodes();
  let starting: Promise<void> | undefined;
  let shutdown: Promise<void> | undefined;
  let stopping = false;
  const gameServer = new Server({
    transport: new WebSocketTransport({
      server: httpServer,
      beforeUpgrade: () => stopping ? new Response(null, { status: 503 }) : undefined,
    }),
    gracefullyShutdown: false,
    greet: false,
  });
  gameServer.define(REACTOR_RESCUE_ROOM, class extends ReactorRescueRoom {
    constructor() {
      super(roomCodes);
    }
  });

  const resolveRoomCode: RequestListener = (request, response) => {
    if (request.method !== 'GET') {
      response.writeHead(405, { Allow: 'GET' }).end();
      return;
    }

    const query = request.url?.slice(ROOM_CODE_PATH.length);
    const result = roomCodes.resolve(new URLSearchParams(query).get('code') ?? '');
    const status = 'roomId' in result ? 200 : result.error === 'invalid-room-code' ? 400 : 404;
    response.writeHead(status, {
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
    });
    response.end(JSON.stringify(result));
  };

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
      if (stopping) {
        response.writeHead(503, { Connection: 'close' }).end();
      } else if (path === ROOM_CODE_PATH) {
        resolveRoomCode(request, response);
      } else if (path?.startsWith('/matchmake/')) {
        matchmaking.call(httpServer, request, response);
      } else {
        handleHttpRequest(request, response);
      }
    });
  }

  function listen(port: number, host: string) {
    if (stopping) return Promise.reject(new Error('The multiplayer server is stopping'));
    return starting ??= bind(port, host);
  }

  function stop() {
    stopping = true;
    return shutdown ??= (async () => {
      // If a stop arrived while binding, wait for startup to settle.
      await starting?.catch(() => {});
      const closed = httpServer.listening
        ? new Promise<void>((resolve, reject) => {
          httpServer.close((error) => error ? reject(error) : resolve());
        })
        : Promise.resolve();
      // Stop the HTTP listener before Colyseus locks and disposes its rooms.
      await Promise.all([closed, gameServer.gracefullyShutdown(false)]);
      gameServer.removeRoomType(REACTOR_RESCUE_ROOM);
    })();
  }

  return { httpServer, gameServer, listen, stop };
}
