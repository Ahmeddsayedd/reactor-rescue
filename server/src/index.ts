import { createMultiplayerServer } from './http.ts';
import { httpOrigin, readServerConfig } from './runtime-config.ts';

async function run() {
  const { host, port } = readServerConfig(process.env);
  const { httpServer, listen, stop } = createMultiplayerServer();
  let stopping = false;

  function removeSignalHandlers() {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }

  function onSignal() {
    if (stopping) return;
    stopping = true;
    void stop().catch((error: unknown) => {
      console.error('Server shutdown failed:', error);
      process.exitCode = 1;
    }).finally(removeSignalHandlers);
  }

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    await listen(port, host);
    const address = httpServer.address();
    if (!stopping && address && typeof address !== 'string') {
      console.log(`HTTP and Colyseus listening at ${httpOrigin(host, address.port)}`);
    }
  } catch (error) {
    removeSignalHandlers();
    await stop();
    throw error;
  }
}

try {
  await run();
} catch (error) {
  console.error('Server startup failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
