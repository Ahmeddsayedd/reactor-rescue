import { expect, it } from 'vitest';
import { httpOrigin, readServerConfig } from './runtime-config.ts';

it('defaults to the local loopback interface and development port', () => {
  expect(readServerConfig({})).toEqual({ host: '127.0.0.1', port: 3000 });
});

it.each([
  ['0.0.0.0', '8080', 'http://0.0.0.0:8080'],
  ['::1', '0', 'http://[::1]:0'],
  ['localhost', '65535', 'http://localhost:65535'],
])('accepts host %s and port %s', (host, port, origin) => {
  expect(readServerConfig({ HOST: host, PORT: port })).toEqual({ host, port: Number(port) });
  expect(httpOrigin(host, Number(port))).toBe(origin);
});

it.each(['', 'https://localhost', 'localhost:3000', 'a..b', '999.0.0.1'])(
  'rejects malformed host %j',
  (host) => expect(() => readServerConfig({ HOST: host })).toThrow('Invalid HOST'),
);

it.each(['', ' ', '-1', '1.5', '0x50', '1e3', '65536'])(
  'rejects malformed or out-of-range port %j',
  (port) => expect(() => readServerConfig({ PORT: port })).toThrow('Invalid PORT'),
);
