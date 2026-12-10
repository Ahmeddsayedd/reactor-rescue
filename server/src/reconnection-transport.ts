import { WebSocketTransport } from '@colyseus/ws-transport';
import { RECONNECT_SUBPROTOCOL } from '../../shared/src/multiplayer.ts';
import type { AdmissionTraffic } from './traffic-limits.ts';

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function readReconnectOffer(header: string | undefined) {
  const [protocol, offer = '', ...extra] = header?.split(',').map((value) => value.trim()) ?? [];
  if (protocol !== RECONNECT_SUBPROTOCOL) return;
  const prefix = `${RECONNECT_SUBPROTOCOL}.`;
  const credential = offer.startsWith(prefix) ? offer.slice(prefix.length) : '';
  return extra.length === 0 && uuidV4.test(credential) ? credential : 'invalid';
}

export class ReconnectionTransport extends WebSocketTransport {
  readonly #traffic: AdmissionTraffic;
  readonly #now: () => number;

  constructor(
    options: ConstructorParameters<typeof WebSocketTransport>[0],
    traffic: AdmissionTraffic,
    now: () => number,
  ) {
    super(options);
    this.#traffic = traffic;
    this.#now = now;
  }

  protected override listenForUpgrade(...[server, filter]: Parameters<WebSocketTransport['listenForUpgrade']>) {
    super.listenForUpgrade(server, (request) => {
      if (filter && !filter(request)) return false;
      if (this.#traffic.take(request.socket.remoteAddress, this.#now())) return true;
      request.socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nRetry-After: 1\r\nContent-Length: 0\r\n\r\n');
      return false;
    });
  }

  protected override onConnection(...args: Parameters<WebSocketTransport['onConnection']>) {
    const [, request, upgrade] = args;
    const credential = readReconnectOffer(request.headers['sec-websocket-protocol']);
    if (upgrade && credential) {
      // Colyseus reads this in-memory URL during admission. The HTTP request URL
      // and the negotiated subprotocol never carry the credential.
      upgrade.url.searchParams.set('reconnectionToken', credential);
    }
    return super.onConnection(...args);
  }
}
