import { DEFAULT_HTTP_PORT } from '../../shared/src/health.ts';
import { createHttpServer } from './http.ts';

createHttpServer().listen(DEFAULT_HTTP_PORT, '127.0.0.1', () => {
  console.log(`HTTP server listening at http://127.0.0.1:${DEFAULT_HTTP_PORT}`);
});
