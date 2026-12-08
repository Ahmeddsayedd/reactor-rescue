import { expect, it } from 'vitest';
import { normalizeRoomCode } from '../../shared/src/room-code.ts';
import { RoomCodes } from './room-codes.ts';

it('generates distinct six-character codes without ambiguous glyphs', () => {
  const codes = new RoomCodes();
  const assigned = Array.from({ length: 100 }, (_, index) => codes.assign(`room-${index}`));
  expect(new Set(assigned).size).toBe(assigned.length);
  for (const code of assigned) expect(code).toMatch(/^[A-HJKMNP-Z2-9]{6}$/);
});

it('normalizes ASCII case and surrounding whitespace and rejects malformed input', () => {
  expect(normalizeRoomCode(' \tabcd23\n')).toBe('ABCD23');
  for (const invalid of ['ABCD2', 'ABCD234', 'ABC 23', 'ABCI23', 'ABCO23', 'ABCL23', 'ABCD01', 'ABCD2ſ']) {
    expect(normalizeRoomCode(invalid)).toBeUndefined();
  }
});

it('retries active and expired collisions without replacing existing mappings', () => {
  const draws = ['ABCD23', 'ABCD23', 'EFGH45', 'ABCD23', 'JKMN67'];
  const codes = new RoomCodes(() => draws.shift()!);
  const first = codes.assign('first');
  expect(codes.assign('second')).toBe('EFGH45');
  expect(codes.resolve(first)).toEqual({ roomId: 'first' });
  codes.release(first);
  expect(codes.assign('third')).toBe('JKMN67');
  expect(codes.resolve(first)).toEqual({ error: 'expired-room-code' });
  expect(codes.resolve('efgh45')).toEqual({ roomId: 'second' });
});

it('fails safely when the retry budget is exhausted', () => {
  const codes = new RoomCodes(() => 'ABCD23');
  codes.assign('first');
  expect(() => codes.assign('second')).toThrow('room-code-unavailable');
  expect(codes.resolve('ABCD23')).toEqual({ roomId: 'first' });
});

it('keeps a retired code expired through repeated cleanup without affecting live codes', () => {
  const draws = ['ABCD23', 'EFGH45'];
  const codes = new RoomCodes(() => draws.shift()!);
  const retired = codes.assign('discarded');
  const live = codes.assign('live');

  codes.release(retired);
  codes.release(retired);

  expect(codes.resolve(retired.toLowerCase())).toEqual({ error: 'expired-room-code' });
  expect(codes.resolve(live)).toEqual({ roomId: 'live' });
});
