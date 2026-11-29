import { createServer } from 'node:http';
import { HEALTH_PATH } from '../../shared/src/health.ts';

export function createHttpServer() {
  return createServer((request, response) => {
    const path = request.url?.split('?', 1)[0];

    if (path !== HEALTH_PATH) {
      response.writeHead(404).end();
      return;
    }

    if (request.method !== 'GET') {
      response.writeHead(405, { Allow: 'GET' }).end();
      return;
    }

    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ status: 'ok' }));
  });
}
