import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { connectionProblem } from './connection-errors.ts';
import { InviteControls } from './invite-controls.tsx';
import * as roomConnection from './room-connection.ts';

function renderEntry(path = '/', snapshot: ReturnType<typeof roomConnection.useRoomConnection> = { status: 'idle' }) {
  vi.spyOn(roomConnection, 'useRoomConnection').mockReturnValue(snapshot);
  return renderToStaticMarkup(<InviteControls page={new URL(path, 'https://reactor.example')} />);
}

afterEach(() => vi.restoreAllMocks());

it('provides separate labeled forms for creating a room and joining by code', () => {
  const markup = renderEntry();
  expect(markup).toContain('aria-labelledby="create-room-title"');
  expect(markup).toContain('aria-labelledby="join-room-title"');
  expect(markup).toContain('<label for="crew-size">Crew size</label>');
  expect(markup).toContain('<option value="4" selected="">4 seats</option>');
  expect(markup).toContain('<label for="room-code">Room code</label>');
  expect(markup).toMatch(/<button[^>]*type="submit">Create room<\/button>/);
  expect(markup).toMatch(/<button[^>]*type="submit">Join room<\/button>/);
});

it('shows the normalized invited room as a single join form and gives malformed links a recovery path', () => {
  const invited = renderEntry('/?invite=abc234');
  expect(invited).toContain('Join invited room');
  expect(invited).toContain('>ABC234</strong>');
  expect(invited).not.toContain('create-room-title');
  expect(invited).not.toContain('id="room-code"');
  const invalid = renderEntry('/?invite=bad');
  expect(invalid).toContain('role="alert"');
  expect(invalid).toContain('invalid room code');
  expect(invalid).toContain('href="/"');
  expect(invalid).not.toContain('type="submit"');
});

it.each([
  [{ status: 'creating' }, 'Creating room…'],
  [{ status: 'joining', roomCode: 'ABC234' }, 'Joining room…'],
  [{ status: 'leaving' }, 'Leaving room…'],
] as const)('disables both forms during $0.status', (snapshot, message) => {
  const markup = renderEntry('/', snapshot);
  expect(markup).toContain(`role="status">${message}`);
  expect(markup.match(/aria-busy="true"/g)).toHaveLength(2);
  expect(markup.match(/type="submit" disabled=""/g)).toHaveLength(2);
  expect(markup).toMatch(/<select[^>]*disabled=""/);
  expect(markup).toMatch(/<input[^>]*disabled=""/);
});

it.each(['room-full', 'room-unavailable', 'network-unavailable'] as const)(
  'presents the %s error and enables retry',
  (errorCode) => {
    const snapshot = { status: 'error', ...connectionProblem(errorCode) } as const;
    const markup = renderEntry('/', snapshot);
    expect(markup).toContain(`role="alert">${snapshot.error}`);
    expect(markup).not.toContain('disabled=""');
  },
);
