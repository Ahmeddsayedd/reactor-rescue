import { Server } from '@colyseus/core';
import { expect, it } from 'vitest';

it('loads the Colyseus server API in Node.js', () => {
  expect(Server.prototype.listen).toBeTypeOf('function');
  expect(Server.prototype.gracefullyShutdown).toBeTypeOf('function');
});
