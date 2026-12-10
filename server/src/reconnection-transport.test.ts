import { expect, it } from 'vitest';
import { RECONNECT_SUBPROTOCOL } from '../../shared/src/multiplayer.ts';
import { readReconnectOffer, ReconnectionTransport } from './reconnection-transport.ts';
import { AdmissionTraffic } from './traffic-limits.ts';

const protocol = RECONNECT_SUBPROTOCOL;
const fixture = '00000000-0000-4000-8000-000000000000';
const offer = `${protocol}.${fixture}`;

it.each([
  [undefined, undefined],
  ['another-protocol', undefined],
  [offer, undefined],
  [protocol, 'invalid'],
  [`${protocol}, ${fixture}`, 'invalid'],
  [`${protocol}, ${protocol}.seat-id`, 'invalid'],
  [`${protocol}, ${offer}, ${offer}`, 'invalid'],
  [`${protocol}, ${offer}`, fixture],
])('parses the reconnect subprotocol offer %s', (header, expected) => {
  expect(readReconnectOffer(header)).toBe(expected);
});

it('shares one transport shutdown completion even before a listener is bound', async () => {
  const transport = new ReconnectionTransport({ noServer: true }, new AdmissionTraffic(), () => 0);
  const shutdown = transport.shutdown();
  expect(transport.shutdown()).toBe(shutdown);
  await shutdown;
  expect(transport.shutdown()).toBe(shutdown);
});
