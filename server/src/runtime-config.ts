import { isIP } from 'node:net';
import { DEFAULT_HTTP_PORT } from '../../shared/src/health.ts';

function isHostname(host: string) {
  const name = host.endsWith('.') ? host.slice(0, -1) : host;
  return name.length <= 253 && !/^[\d.]+$/.test(name) && name.split('.').every(
    (label) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label),
  );
}

export function readServerConfig(env: Readonly<Record<string, string | undefined>>) {
  const host = env.HOST ?? '127.0.0.1';
  if (host.includes('%') || (!isIP(host) && !isHostname(host))) {
    throw new Error('Invalid HOST. Use a hostname or an IPv4 or IPv6 address.');
  }

  const value = env.PORT ?? String(DEFAULT_HTTP_PORT);
  if (!/^\d{1,5}$/.test(value) || Number(value) > 65_535) {
    throw new Error('Invalid PORT. Use a whole number from 0 to 65535.');
  }
  return { host, port: Number(value) };
}

export function httpOrigin(host: string, port: number) {
  const hostname = isIP(host) === 6 ? `[${host}]` : host;
  return `http://${hostname}:${port}`;
}
