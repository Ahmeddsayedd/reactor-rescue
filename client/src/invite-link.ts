import { normalizeRoomCode } from '../../shared/src/room-code.ts';

const inviteParameter = 'invite';

export function createInviteLink(page: URL, input: string) {
  const code = normalizeRoomCode(input);
  if (!code) throw new Error('The room code is invalid.');
  const link = new URL('/', page.origin);
  link.searchParams.set(inviteParameter, code);
  return link.href;
}

export function readInviteLink(page: URL) {
  const values = page.searchParams.getAll(inviteParameter);
  if (values.length === 0) return { status: 'absent' } as const;
  const code = values.length === 1 ? normalizeRoomCode(values[0] ?? '') : undefined;
  return code ? { status: 'valid', code } as const : { status: 'invalid' } as const;
}
