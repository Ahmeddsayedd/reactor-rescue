import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, CloseCode, ServerError, type Room, type SeatReservation } from '@colyseus/sdk';
import { HEALTH_PATH } from '../../shared/src/health.ts';
import {
  ACTION_ACKNOWLEDGEMENT_MESSAGE, ACTION_GENERATION_MESSAGE, ACTION_MESSAGE, MULTIPLAYER_PROTOCOL_VERSION,
  PROTOCOL_INCOMPATIBLE_MATCHMAKE_CODE, REACTOR_RESCUE_ROOM, YOUR_SEAT_MESSAGE, type ActionAcknowledgement,
} from '../../shared/src/multiplayer.ts';
import { normalizeRoomCode, ROOM_CODE_PATH } from '../../shared/src/room-code.ts';
import type { SynchronizedRoomState } from './room-state.ts';

const defaults = {
  requestMs: 8_000, connectMs: 8_000, wakeMs: 25_000, overallMs: 120_000, cleanupMs: 4_000, retryDelaysMs: [4_000, 6_000],
};

type Layer = 'hosting' | 'transport' | 'protocol' | 'application' | 'cleanup';
type SmokeRoom = Room<unknown, SynchronizedRoomState>;
type ManagedRoom = Pick<SmokeRoom, 'connection' | 'leave' | 'onLeave'>;

class SmokeFailure extends Error {
  readonly layer: Layer;

  constructor(layer: Layer, message: string) {
    super(message);
    this.layer = layer;
  }
}

export function parseSmokeOrigin(input: string | undefined) {
  const url = input ? URL.parse(input) : null;
  const loopback = url && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!url || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Supply an HTTPS origin without credentials or a path. HTTP is available for loopback tests.');
  }
  return url;
}

export function parseSmokeArguments(args: string[]) {
  const [baseUrl, flag, value] = args;
  const origin = parseSmokeOrigin(baseUrl);
  if (args.length === 1) return { origin, protocolVersion: MULTIPLAYER_PROTOCOL_VERSION };
  const protocolVersion = Number(value);
  if (args.length !== 3 || flag !== '--protocol-version' || !value || !/^[1-9]\d*$/.test(value)
    || !Number.isSafeInteger(protocolVersion)) {
    throw new Error('Supply a positive integer protocol version.');
  }
  return { origin, protocolVersion };
}

function bounded<T>(operation: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    function abort() { reject(signal.reason); }
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    void operation.then(
      (value) => { signal.removeEventListener('abort', abort); resolve(value); },
      (error: unknown) => { signal.removeEventListener('abort', abort); reject(error); },
    );
  });
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
}

async function readJson(response: Response, description: string) {
  try {
    return await response.json() as Record<string, unknown> | null;
  } catch {
    throw new SmokeFailure('application', `${description} did not return valid JSON.`);
  }
}

function assetUrl(origin: URL, html: string, pattern: RegExp) {
  const path = pattern.exec(html)?.[1];
  const url = path && URL.parse(path, origin.href);
  if (!url || url.origin !== origin.origin || !url.pathname.startsWith('/assets/') || url.username || url.password) {
    throw new SmokeFailure('application', 'Expected a same-origin production asset under /assets/.');
  }
  return url;
}

export async function runDeploymentSmoke(
  origin: URL, report: (line: string) => void, limits = defaults, protocolVersion = MULTIPLAYER_PROTOCOL_VERSION,
) {
  const overall = AbortSignal.timeout(limits.overallMs);
  const sockets: { room: ManagedRoom; joined: boolean }[] = [];
  const socketProtocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';
  const options = { protocolVersion, crewSize: 2, includeSeatId: true };

  async function check<T>(name: string, layer: Layer, fallback: string, run: () => Promise<T>) {
    try {
      const result = await run();
      report(`PASS ${name}`);
      return result;
    } catch (error) {
      const failure = error instanceof SmokeFailure ? error : new SmokeFailure(layer, fallback);
      report(`FAIL [${failure.layer}] ${name}. ${failure.message}`);
      throw failure;
    }
  }

  function request(url: string | URL, init?: RequestInit, timeout = limits.requestMs) {
    return fetch(url instanceof URL ? url : new URL(url, origin.href), {
      ...init, redirect: 'manual', signal: AbortSignal.any([overall, AbortSignal.timeout(timeout)]),
    });
  }

  async function requireStatus(response: Response, expected = 200) {
    if (response.status === expected) return;
    await response.body?.cancel();
    const layer = [502, 503, 504].includes(response.status) ? 'hosting' : 'application';
    throw new SmokeFailure(layer, `HTTP ${response.status}. Expected HTTP ${expected}.`);
  }

  async function health() {
    const attempts = limits.retryDelaysMs.length + 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const response = await request(HEALTH_PATH, undefined, limits.wakeMs)
        .catch(() => undefined);
      if (response && ![502, 503, 504].includes(response.status)) {
        await requireStatus(response);
        const body = await readJson(response, 'Health endpoint');
        if (body?.status !== 'ok' || Object.keys(body).length !== 1) {
          throw new SmokeFailure('application', 'Expected the health JSON {"status":"ok"}.');
        }
        return;
      }
      await response?.body?.cancel();
      if (attempt === attempts - 1) {
        throw new SmokeFailure('hosting', `Health unavailable after ${attempts} attempts (${response ? `HTTP ${response.status}` : 'request failed or timed out'}).`);
      }
      report(`RETRY [hosting] Health attempt ${attempt + 1}/${attempts} unavailable. Waiting for the service to wake.`);
      await delay(limits.retryDelaysMs[attempt], undefined, { signal: overall });
    }
  }

  async function admit(method: 'create' | 'joinById', target: string) {
    const response = await request(`/matchmake/${method}/${target}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options),
    }).catch(() => { throw new SmokeFailure('transport', 'Matchmaking HTTP request failed or timed out.'); });
    if (response.status === PROTOCOL_INCOMPATIBLE_MATCHMAKE_CODE) {
      await response.body?.cancel();
      throw new SmokeFailure('protocol', `Deployment rejected client protocol ${protocolVersion} (HTTP 409). Check the deployed release and its protocol version.`);
    }
    await requireStatus(response);
    const body = await readJson(response, 'Matchmaking');
    if (!isId(body?.roomId) || !isId(body.sessionId) || !isId(body.processId) || body.name !== REACTOR_RESCUE_ROOM) {
      throw new SmokeFailure('protocol', 'Matchmaking returned an invalid room reservation.');
    }
    const reservation: SeatReservation = { roomId: body.roomId, sessionId: body.sessionId, processId: body.processId, name: body.name };
    if (typeof body.publicAddress === 'string') reservation.publicAddress = body.publicAddress;
    let seatId: unknown;
    const client = new class extends Client {
      protected override createRoom<T>(name: string) {
        const room = super.createRoom<T>(name);
        room.reconnection.enabled = false;
        room.onMessage<unknown>(YOUR_SEAT_MESSAGE, (seat) => { seatId = seat; });
        room.onMessage(ACTION_GENERATION_MESSAGE, () => {});
        sockets.push({ room, joined: false });
        return room;
      }
    }(origin.origin, {
      urlBuilder(url) {
        if (url.protocol !== socketProtocol || url.host !== origin.host || url.username || url.password) {
          throw new SmokeFailure('transport', 'WebSocket endpoint must use the supplied origin and its matching security scheme.');
        }
        return url.href;
      },
    });
    const room = await bounded(client.consumeSeatReservation<SynchronizedRoomState>(reservation),
      AbortSignal.any([overall, AbortSignal.timeout(limits.connectMs)])).catch((error: unknown) => {
      if (error instanceof SmokeFailure) throw error;
      const detail = error instanceof ServerError && Number.isInteger(error.code) ? ` (code ${error.code})` : '';
      throw new SmokeFailure('transport', `WebSocket room handshake failed or timed out${detail}. Check upgrade routing.`);
    });
    const managed = sockets.find((entry) => entry.room === room);
    if (managed) managed.joined = true;
    return { room, seat: () => seatId };
  }

  async function observe(rooms: SmokeRoom[], matches: () => boolean) {
    const signal = AbortSignal.any([overall, AbortSignal.timeout(limits.connectMs)]);
    while (!matches()) {
      if (rooms.some((room) => !room.connection.isOpen)) {
        throw new SmokeFailure('transport', 'A WebSocket closed before the expected room update arrived.');
      }
      await delay(25, undefined, { signal });
    }
  }

  let passed = false;
  try {
    await check('GET /health', 'hosting', 'Health request failed or exceeded its time budget.', health);
    const html = await check('Homepage', 'hosting', 'Homepage request failed or timed out.', async () => {
      const response = await request('/');
      await requireStatus(response);
      if (!response.headers.get('content-type')?.startsWith('text/html')) {
        await response.body?.cancel();
        throw new SmokeFailure('application', 'Expected an HTML homepage.');
      }
      const text = await response.text();
      if (!/<title>Reactor Rescue<\/title>/i.test(text)) throw new SmokeFailure('application', 'Expected the Reactor Rescue homepage.');
      return text;
    });
    for (const [name, pattern, mime] of [
      ['JavaScript asset', /<script\b[^>]*\bsrc=["']([^"']+\.js)["']/i, /^(text|application)\/javascript\b/],
      ['CSS asset', /<link\b[^>]*\bhref=["']([^"']+\.css)["']/i, /^text\/css\b/],
    ] as const) {
      await check(name, 'hosting', 'Asset download failed or timed out.', async () => {
        const response = await request(assetUrl(origin, html, pattern));
        await requireStatus(response);
        if (!mime.test(response.headers.get('content-type') ?? '')) {
          await response.body?.cancel();
          throw new SmokeFailure('application', 'Production asset has an unexpected Content-Type.');
        }
        if ((await response.arrayBuffer()).byteLength === 0) throw new SmokeFailure('application', 'Production asset is empty.');
      });
    }

    const host = await check(`Create room over ${socketProtocol.slice(0, -1).toUpperCase()}`, 'transport', 'Room creation failed.', () =>
      admit('create', REACTOR_RESCUE_ROOM));
    const roomId = await check('Room-code lookup', 'application', 'The room code was unavailable or lookup timed out.', async () => {
      await observe([host.room], () => Boolean(host.room.state?.roomCode));
      const code = normalizeRoomCode(host.room.state.roomCode ?? '');
      if (!code) throw new SmokeFailure('application', 'The room published an invalid invite code.');
      const response = await request(`${ROOM_CODE_PATH}?code=${code}`);
      await requireStatus(response);
      const lookup = await readJson(response, 'Room-code lookup');
      if (lookup?.roomId !== host.room.roomId) throw new SmokeFailure('application', 'The invite code resolved to a different room.');
      return host.room.roomId;
    });
    const guest = await check(`Join by room code over ${socketProtocol.slice(0, -1).toUpperCase()}`, 'transport', 'Room join failed.', () =>
      admit('joinById', roomId));
    await check('Distinct identities and synchronized authoritative action', 'application', 'Both clients did not converge on the intended roster and action before the deadline.', async () => {
      const views = [host.room, guest.room];
      await observe(views, () => views.every((room) => room.state?.crew?.size === 2) && isId(host.seat()) && isId(guest.seat()));
      const hostSeat = host.seat();
      const guestSeat = guest.seat();
      if (!isId(hostSeat) || !isId(guestSeat)) throw new SmokeFailure('application', 'Server did not assign two private seat IDs.');
      const first = host.room.state.crew.get(hostSeat)?.playerId;
      const second = host.room.state.crew.get(guestSeat)?.playerId;
      if (guest.room.roomId !== roomId || hostSeat === guestSeat || !first || !second || first === second
        || !views.every(({ state }) => state.phase === 'lobby' && state.hostSeatId === hostSeat
          && state.crew.get(hostSeat)?.playerId === first && state.crew.get(guestSeat)?.playerId === second
          && [...state.crew.values()].every((seat) => seat.connected && !seat.isBot))) {
        throw new SmokeFailure('application', 'Clients did not receive distinct human seats in the same authoritative lobby.');
      }
      const requestId = randomUUID();
      let acknowledgement: ActionAcknowledgement | undefined;
      const unsubscribe = host.room.onMessage<ActionAcknowledgement>(ACTION_ACKNOWLEDGEMENT_MESSAGE, (reply) => {
        if (reply?.requestId === requestId) acknowledgement = reply;
      });
      try {
        host.room.send(ACTION_MESSAGE, { scope: 'lobby', requestId, intent: { kind: 'select-role', role: 'engineer' } });
        await observe(views, () => acknowledgement !== undefined);
        if (acknowledgement?.result !== 'accepted') throw new SmokeFailure('application', 'The server rejected the lobby role action.');
        await observe(views, () => views.every(({ state }) => state.crew.get(hostSeat)?.role === 'engineer'));
      } finally {
        unsubscribe();
      }
    });
    passed = true;
  } catch {
    // The failed check already reported its layer and diagnostic.
  } finally {
    if (sockets.length > 0) {
      try {
        await check('Close smoke clients', 'cleanup', 'Could not confirm all socket closures. The server will release disconnected or unconsumed seats by its existing expiry policy.', async () => {
          const leaveDeadline = AbortSignal.timeout(limits.cleanupMs / 2);
          const results = await Promise.allSettled(sockets.map(async ({ room, joined }) => {
            if (!joined) {
              room.connection?.close(CloseCode.CONSENTED);
              return false;
            }
            try {
              if (await bounded(room.leave(), leaveDeadline) !== CloseCode.CONSENTED) throw new Error('Non-consented close');
              return false;
            } catch {
              if (!room.connection.isOpen) throw new Error('Socket closed without consent confirmation');
              const closed = Promise.withResolvers<number>();
              room.onLeave.once(closed.resolve);
              room.connection.close(CloseCode.CONSENTED);
              if (await bounded(closed.promise, AbortSignal.timeout(limits.cleanupMs / 2)) !== CloseCode.CONSENTED) {
                throw new Error('Non-consented socket close');
              }
              return true;
            }
          }));
          if (results.some((result) => result.status === 'fulfilled' && result.value)) {
            report('NOTE [cleanup] Used a consented WebSocket close after the SDK leave deadline.');
          }
          if (results.some(({ status }) => status === 'rejected')) throw new Error('Client cleanup failed');
        });
      } catch {
        passed = false;
      }
    }
  }
  return passed;
}

if (import.meta.main) {
  try {
    const { origin, protocolVersion } = parseSmokeArguments(process.argv.slice(2));
    console.log(`Smoke check ${origin.origin} at ${new Date().toISOString()} (client protocol ${protocolVersion})`);
    const watchdog = setTimeout(() => {
      console.error('FAIL [cleanup] The smoke process exceeded its overall deadline.');
      process.exit(1);
    }, defaults.overallMs + defaults.cleanupMs + 1_000).unref();
    const passed = await runDeploymentSmoke(origin, (line) => console.log(line), defaults, protocolVersion);
    console.log(`${passed ? 'PASS' : 'FAIL'} deployment smoke at ${new Date().toISOString()}`);
    process.exitCode = passed ? 0 : 1;
    if (passed) clearTimeout(watchdog);
  } catch {
    console.error('Usage: npm run smoke:deployment -- https://your-service.example [--protocol-version N]');
    console.error('Provide an HTTPS origin without credentials or a path. HTTP is allowed for loopback.');
    process.exitCode = 2;
  }
}
