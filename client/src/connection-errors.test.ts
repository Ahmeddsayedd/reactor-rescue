import { matchMaker } from '@colyseus/core';
import { CloseCode, ErrorCode, MatchMakeError } from '@colyseus/sdk';
import { expect, it, vi } from 'vitest';
import { startMultiplayerHarness } from '../../server/test/multiplayer-harness.ts';
import { MULTIPLAYER_PROTOCOL_VERSION, PROTOCOL_INCOMPATIBLE_MATCHMAKE_CODE, REACTOR_RESCUE_ROOM } from '../../shared/src/multiplayer.ts';
import { describeConnectionFailure } from './connection-errors.ts';
import { createRoomConnection } from './room-connection.ts';

it('rejects bad matchmaking versions before creating a room or reserving a seat', async () => {
  const harness = await startMultiplayerHarness({});
  const incompatible = { code: PROTOCOL_INCOMPATIBLE_MATCHMAKE_CODE, message: 'protocol-incompatible' };
  try {
    for (const options of [{}, { protocolVersion: String(MULTIPLAYER_PROTOCOL_VERSION) }, { protocolVersion: MULTIPLAYER_PROTOCOL_VERSION + 1 }]) {
      await expect(harness.createRoom(REACTOR_RESCUE_ROOM, options)).rejects.toMatchObject(incompatible);
    }
    expect(await matchMaker.query({ name: REACTOR_RESCUE_ROOM })).toHaveLength(0);

    const host = await harness.createRoom(REACTOR_RESCUE_ROOM);
    await expect(harness.joinRoom(host.roomId, { protocolVersion: MULTIPLAYER_PROTOCOL_VERSION + 1 }))
      .rejects.toMatchObject(incompatible);
    expect(await matchMaker.query({ roomId: host.roomId })).toEqual([expect.objectContaining({ clients: 1 })]);

    const guest = await harness.joinRoom(host.roomId);
    expect(guest.roomId).toBe(host.roomId);
    expect(guest.connection.isOpen).toBe(true);
  } finally {
    await harness.close();
  }
});

it('reports a real version rejection separately from temporary transport failure', async () => {
  const harness = await startMultiplayerHarness({});
  const connection = createRoomConnection(harness.origin);
  const fetch = globalThis.fetch;
  const sendStaleVersion: typeof fetch = (url, options) => fetch(url, {
    ...options, body: JSON.stringify({ protocolVersion: MULTIPLAYER_PROTOCOL_VERSION + 1 }),
  });
  try {
    vi.stubGlobal('fetch', sendStaleVersion);
    expect(await connection.create()).toBe(false);
    expect(connection.getSnapshot()).toMatchObject({
      status: 'error', errorCode: 'protocol-incompatible', error: expect.stringContaining('Refresh'),
    });

    vi.stubGlobal('fetch', async () => { throw new TypeError('private transport diagnostic'); });
    expect(await connection.create()).toBe(false);
    expect(connection.getSnapshot()).toMatchObject({
      status: 'error', errorCode: 'network-unavailable', error: expect.stringContaining('Check your connection'),
    });
    vi.unstubAllGlobals();
    expect(await connection.create()).toBe(true);
  } finally {
    vi.unstubAllGlobals();
    try {
      await connection.leave();
    } finally {
      await harness.close();
    }
  }
});

it.each([
  [ErrorCode.MATCHMAKE_INVALID_ROOM_ID, 'room-unavailable'],
  [CloseCode.ABNORMAL_CLOSURE, 'network-unavailable'],
  [503, 'network-unavailable'],
  [ErrorCode.MATCHMAKE_UNHANDLED, 'unexpected-server-error'],
] as const)('classifies code %s without forwarding upstream details', (code, errorCode) => {
  const failure = describeConnectionFailure(new MatchMakeError('private server diagnostic', code));
  expect(failure.errorCode).toBe(errorCode);
  expect(failure.error).not.toContain('private server diagnostic');
});
