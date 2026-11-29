import { DEFAULT_HTTP_PORT } from '../../shared/src/health.ts';
import { createMultiplayerServer } from './http.ts';

const host = '127.0.0.1';
const { listen } = createMultiplayerServer();
await listen(DEFAULT_HTTP_PORT, host);
console.log(`HTTP and Colyseus listening at http://${host}:${DEFAULT_HTTP_PORT}`);
