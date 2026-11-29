import { Client } from '@colyseus/sdk';
import { build } from 'vite';
import { expect, it } from 'vitest';

it('loads the typed Colyseus client API', () => {
  const client = new Client('https://example.invalid');
  expect(client.joinById).toBeTypeOf('function');
});

it('bundles the browser connection adapter and SDK without Node externals', async () => {
  const entry = 'colyseus-browser-smoke';
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      rolldownOptions: {
        input: entry,
        preserveEntrySignatures: 'strict',
      },
    },
    plugins: [{
      name: entry,
      resolveId: (id) => id === entry ? '\0' + entry : undefined,
      load: (id) => id === '\0' + entry
        ? 'export { Client } from "@colyseus/sdk"; export { createRoomConnection, useRoomConnection } from "/client/src/room-connection.ts";'
        : undefined,
    }],
  });

  if (!('output' in result)) throw new Error('Expected one browser build output');
  const chunks = result.output.filter((output) => output.type === 'chunk');
  expect(chunks.find((chunk) => chunk.isEntry)?.exports).toEqual(expect.arrayContaining([
    'Client', 'createRoomConnection', 'useRoomConnection',
  ]));
  expect(chunks.flatMap((chunk) => chunk.moduleIds)).not.toEqual(expect.arrayContaining([
    expect.stringContaining('__vite-browser-external'),
  ]));
});
