import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './browser',
  testMatch: '**/*.pw.ts',
  workers: 1,
  forbidOnly: !!process.env.CI,
  timeout: 270_000,
  expect: { timeout: 5_000 },
  use: {
    ...devices['Desktop Chrome'],
    actionTimeout: 5_000,
    navigationTimeout: 10_000,
    screenshot: 'only-on-failure',
    // Reconnect credentials travel in WebSocket subprotocol headers.
    trace: 'off',
    video: 'off',
  },
  projects: [{
    name: 'desktop',
    use: { channel: process.env.REACTOR_BROWSER_CHANNEL || undefined },
  }],
  webServer: {
    command: 'node dist/server/src/index.js --serve-client',
    env: { HOST: '127.0.0.1', PORT: '0' },
    wait: { stdout: /HTTP and Colyseus listening at (?<reactor_browser_origin>http:\/\/127\.0\.0\.1:\d+)/ },
    timeout: 15_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 8_000 },
  },
});
