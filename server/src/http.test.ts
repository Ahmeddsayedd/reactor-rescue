import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHttpServer } from './http.ts';

describe('HTTP health endpoint', () => {
  const server = createHttpServer();
  let origin: string;

  beforeAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected the test server to bind a TCP port');
    }
    origin = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });

  it('returns HTTP 200 and a JSON health status', async () => {
    const response = await fetch(`${origin}/health`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    await expect(response.json()).resolves.toEqual({ status: 'ok' });
  });

  it('rejects unsupported methods and advertises GET', async () => {
    const response = await fetch(`${origin}/health`, { method: 'POST' });

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
  });

  it('returns HTTP 404 for unknown paths', async () => {
    const response = await fetch(`${origin}/healthcheck`);

    expect(response.status).toBe(404);
  });
});
