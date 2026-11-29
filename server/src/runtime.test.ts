import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Room } from '@colyseus/core';
import { expect, it, vi } from 'vitest';
import { startMultiplayerHarness } from '../test/multiplayer-harness.ts';

const entry = fileURLToPath(new URL('./index.ts', import.meta.url));

it('fails startup with a clear configuration error before binding', () => {
  const child = spawnSync(process.execPath, [entry], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: 'invalid' },
    encoding: 'utf8',
    timeout: 3_000,
  });
  expect(child.status).toBe(1);
  expect(child.stderr).toContain('Server startup failed: Invalid PORT');
  expect(child.stdout).not.toContain('listening');
});

it('stops admissions immediately, then drains active rooms, clients and timers once', async () => {
  const releaseDisposal = Promise.withResolvers<void>();
  let disposalCount = 0;
  const rooms: Room[] = [];
  class ShutdownRoom extends Room {
    onCreate() {
      rooms.push(this);
      this.clock.setInterval(() => {}, 1_000);
    }

    async onDispose() {
      disposalCount++;
      await releaseDisposal.promise;
    }
  }
  const harness = await startMultiplayerHarness({ shutdown: ShutdownRoom });

  try {
    const first = await harness.createRoom('shutdown');
    const second = await harness.joinRoom(first.roomId);
    const health = await fetch(`${harness.origin}/health`);
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toEqual({ status: 'ok' });

    const stopping = harness.stopServer();
    try {
      expect(harness.stopServer()).toBe(stopping);
      await vi.waitFor(() => expect(disposalCount).toBe(1));
      await expect(fetch(`${harness.origin}/health`, { signal: AbortSignal.timeout(1_000) })).rejects.toThrow();
      await expect(harness.createRoom('shutdown')).rejects.toThrow();
    } finally {
      releaseDisposal.resolve();
      await stopping;
    }
    expect(disposalCount).toBe(1);
    expect(first.connection.isOpen).toBe(false);
    expect(second.connection.isOpen).toBe(false);
    expect(rooms[0]?.clock.running).toBe(false);
    expect(rooms[0]?.clock.delayed).toHaveLength(0);
  } finally {
    releaseDisposal.resolve();
    await harness.close();
  }
});

it.each(['SIGINT', 'SIGTERM'] as const)('the server entry point shuts down cleanly on %s', async (signal) => {
  const windows = process.platform === 'win32';
  // Windows child.kill() terminates forcibly. Deliver the same Node signal
  // event in that child over IPC so the real entry-point handler runs.
  const signalBridge = 'import process from "node:process"; process.once("message", (signal) => { process.emit(signal); process.disconnect(); });';
  const child = spawn(process.execPath, [
    ...(windows ? ['--import', `data:text/javascript,${encodeURIComponent(signalBridge)}`] : []),
    entry,
  ], {
    env: { ...process.env, HOST: '0.0.0.0', PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe', ...(windows ? ['ipc' as const] : [])],
  });
  const exited = once(child, 'exit');
  let output = '';
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });

  try {
    const listening = /HTTP and Colyseus listening at http:\/\/0\.0\.0\.0:(\d+)/;
    await vi.waitFor(() => expect(output).toMatch(listening), { timeout: 3_000 });
    const port = listening.exec(output)?.[1];
    const url = `http://127.0.0.1:${port}/health`;
    const health = await fetch(url, { signal: AbortSignal.timeout(1_000) });
    expect(health.status).toBe(200);
    await health.text();

    if (windows) child.send(signal);
    else expect(child.kill(signal)).toBe(true);
    await vi.waitFor(() => expect(child.exitCode).toBe(0), { timeout: 3_000 });
    await expect(exited).resolves.toEqual([0, null]);
    await expect(fetch(url, { signal: AbortSignal.timeout(1_000) })).rejects.toThrow();
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  }
}, 8_000);
