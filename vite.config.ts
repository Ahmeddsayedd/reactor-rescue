import { defineConfig } from 'vite';
import { httpOrigin, readServerConfig } from './server/src/runtime-config.ts';
import { HEALTH_PATH } from './shared/src/health.ts';

export default defineConfig(({ command }) => {
  const { host, port } = readServerConfig(command === 'serve' ? process.env : {});
  const proxyHost = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;
  return {
    build: {
      outDir: 'dist/client',
    },
    server: {
      proxy: {
        [HEALTH_PATH]: httpOrigin(proxyHost, port),
      },
    },
  };
});
