import { defineConfig } from 'vite';
import { DEFAULT_HTTP_PORT, HEALTH_PATH } from './shared/src/health.ts';

export default defineConfig({
  build: {
    outDir: 'dist/client',
  },
  server: {
    proxy: {
      [HEALTH_PATH]: `http://127.0.0.1:${DEFAULT_HTTP_PORT}`,
    },
  },
});
