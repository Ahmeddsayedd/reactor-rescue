import { createConnection, createServer, type Socket } from 'node:net';

/** Delays ordered TCP chunks on the WebSocket path, including the upgrade. */
export async function startDelayedWebSocket(origin: string, delays: readonly number[]) {
  const target = new URL(origin);
  if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || !target.port || !delays.length) {
    throw new Error('Expected a loopback server and a nonempty delay profile');
  }
  const connections = new Set<() => void>();
  const forwarded = { upstream: 0, downstream: 0 };
  let interrupted = false;
  const server = createServer((client) => {
    if (interrupted) {
      client.destroy();
      return;
    }
    const upstream = createConnection({ host: target.hostname, port: Number(target.port) });
    const timers = new Set<ReturnType<typeof setTimeout>>();
    for (const socket of [client, upstream]) {
      socket.setNoDelay(true);
      socket.on('error', disconnect);
      socket.on('close', disconnect);
    }
    connections.add(disconnect);
    relay(client, upstream, 'upstream');
    relay(upstream, client, 'downstream');

    function disconnect() {
      connections.delete(disconnect);
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      client.destroy();
      upstream.destroy();
    }

    function relay(source: Socket, destination: Socket, direction: keyof typeof forwarded) {
      let index = 0;
      const queue: { due: number; chunk: Buffer }[] = [];

      function forward(chunk: Buffer) {
        forwarded[direction]++;
        destination.write(chunk);
      }

      function schedule() {
        const next = queue[0];
        if (!next) return;
        const timer = setTimeout(() => {
          timers.delete(timer);
          queue.shift();
          forward(next.chunk);
          schedule();
        }, Math.max(0, Math.ceil(next.due - performance.now())));
        timers.add(timer);
      }

      source.on('data', (chunk: Buffer) => {
        const delay = delays[index++ % delays.length]!;
        if (delays.length === 1 && delay === 0) {
          forward(chunk);
          return;
        }
        // A later chunk cannot overtake bytes already queued on the stream.
        queue.push({ due: performance.now() + delay, chunk });
        if (queue.length === 1) schedule();
      });
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected loopback relay port');
  const relayOrigin = `http://127.0.0.1:${address.port}`;
  return {
    origin: relayOrigin,
    forwarded,
    route(url: URL) {
      if (url.protocol === 'ws:' && url.host === target.host) url.port = String(address.port);
      return url.href;
    },
    interrupt() {
      interrupted = true;
      for (const disconnect of connections) disconnect();
    },
    resume() { interrupted = false; },
    close() {
      interrupted = true;
      for (const disconnect of connections) disconnect();
      return new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}
