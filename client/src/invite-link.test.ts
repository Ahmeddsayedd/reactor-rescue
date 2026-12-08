import { matchMaker } from '@colyseus/core';
import { expect, it, vi } from 'vitest';
import { LOBBY_EXPIRATION_MS } from '../../server/src/reactor-rescue-room.ts';
import { startMultiplayerHarness } from '../../server/test/multiplayer-harness.ts';
import { createInviteLink, readInviteLink } from './invite-link.ts';
import { createRoomConnection } from './room-connection.ts';

it.each(['http://localhost:5173', 'https://crew.example'])('shares only the normalized code on %s', (origin) => {
  const page = new URL('/?sessionId=private&reconnectionToken=private#private', origin);
  const link = createInviteLink(page, ' abcd23 ');
  expect(link).toBe(`${origin}/?invite=ABCD23`);
  expect(readInviteLink(new URL(link))).toEqual({ status: 'valid', code: 'ABCD23' });
});

it('distinguishes missing, normalized and malformed invite parameters', () => {
  const page = (search: string) => new URL(`http://localhost:5173/${search}`);
  expect(readInviteLink(page(''))).toEqual({ status: 'absent' });
  expect(readInviteLink(page('?invite=%20abcd23%20'))).toEqual({ status: 'valid', code: 'ABCD23' });
  for (const query of ['?invite=', '?invite=ABCD2', '?invite=OO0000', '?invite=%ZZ', '?invite=ABCD23&invite=EFGH45']) {
    expect(readInviteLink(page(query))).toEqual({ status: 'invalid' });
  }
  expect(() => createInviteLink(page(''), 'OO0000')).toThrow('The room code is invalid.');
});

it('joins the invited production room through an independent connection and reports expired and unknown invites', async () => {
  const harness = await startMultiplayerHarness({});
  const host = createRoomConnection(harness.origin);
  const guest = createRoomConnection(harness.origin.replace('http:', 'ws:'));
  const other = createRoomConnection(harness.origin);
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    expect(await host.create()).toBe(true);
    expect(await other.create()).toBe(true);
    await vi.waitFor(() => expect(host.getSnapshot()).toMatchObject({ state: { roomCode: expect.any(String) } }));
    await vi.waitFor(() => expect(other.getSnapshot()).toMatchObject({ state: { roomCode: expect.any(String) } }));
    const hostSnapshot = host.getSnapshot();
    const otherSnapshot = other.getSnapshot();
    if (hostSnapshot.status !== 'connected' || !hostSnapshot.state?.roomCode
      || otherSnapshot.status !== 'connected' || !otherSnapshot.state?.roomCode) throw new Error('Expected two live rooms');

    const page = new URL('http://localhost:5173/');
    const invite = readInviteLink(new URL(createInviteLink(page, hostSnapshot.state.roomCode)));
    if (invite.status !== 'valid') throw new Error('Expected a valid invitation');
    expect(await guest.joinByCode(invite.code)).toBe(true);
    await vi.waitFor(() => expect(guest.getSnapshot()).toMatchObject({
      status: 'connected', roomId: hostSnapshot.roomId, state: { roomCode: invite.code },
    }));
    expect(hostSnapshot.roomId).not.toBe(otherSnapshot.roomId);

    const room = matchMaker.getLocalRoomById(hostSnapshot.roomId);
    if (!room) throw new Error('Expected the invited room to be running');
    await guest.leave();
    await host.leave();
    await vi.waitFor(() => expect(room.clients).toHaveLength(0));
    now = LOBBY_EXPIRATION_MS;
    expect(await guest.joinByCode(invite.code)).toBe(false);
    expect(guest.getSnapshot()).toMatchObject({ status: 'error', errorCode: 'room-unavailable', error: expect.stringContaining('expired') });
    const unknown = ['AAAAAA', 'BBBBBB', 'CCCCCC'].find((code) => code !== invite.code && code !== otherSnapshot.state?.roomCode)!;
    expect(await guest.joinByCode(unknown)).toBe(false);
    expect(guest.getSnapshot()).toMatchObject({ status: 'error', errorCode: 'room-unavailable', error: expect.stringContaining('No room matches') });
    expect(await guest.joinByCode('OO0000')).toBe(false);
    expect(guest.getSnapshot()).toMatchObject({ status: 'error', errorCode: 'invalid-room-code' });
  } finally {
    clock.mockRestore();
    try {
      await Promise.all([guest.leave(), host.leave(), other.leave()]);
    } finally {
      await harness.close();
    }
  }
});
