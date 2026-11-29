import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { Server } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { HEALTH_PATH } from '../../shared/src/health.ts';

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

export function createMultiplayerServer(gracefullyShutdown = true) {
  const httpServer = createServer(handleHttpRequest);
  const gameServer = new Server({
    transport: new WebSocketTransport({ server: httpServer }),
    gracefullyShutdown,
    greet: false,
  });

  async function listen(port: number, host: string) {
    await Promise.all([once(httpServer, 'listening'), gameServer.listen(port, host)]);

    // Colyseus prepends its router on startup. Dispatch each request once
    // so its default routes cannot change the existing HTTP responses.
    const listeners = httpServer.listeners('request') as RequestListener[];
    const matchmaking = listeners.find((listener) => listener !== handleHttpRequest);
    if (listeners.length !== 2 || !matchmaking || !listeners.includes(handleHttpRequest)) {
      await gameServer.gracefullyShutdown(false);
      throw new Error('Expected one Colyseus request handler on the shared HTTP server');
    }
    httpServer.removeListener('request', matchmaking);
    httpServer.removeListener('request', handleHttpRequest);
    httpServer.on('request', (request, response) => {
      if (requestPath(request.url)?.startsWith('/matchmake/')) {
        matchmaking.call(httpServer, request, response);
      } else {
        handleHttpRequest(request, response);
      }
    });
  }

  return { httpServer, gameServer, listen };
}
