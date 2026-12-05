import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { CrewSeatState, SynchronizedRoomState } from '../../server/src/room-state.ts';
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

function connectedRoom(phase: 'lobby' | 'active' | 'ended' = 'lobby') {
  const state = new SynchronizedRoomState({ phase, roundId: 'live-round', roomCode: 'ABCD23', hostSeatId: 'host-seat' });
  state.crew.set('host-seat', new CrewSeatState({ displayName: 'Alex', connected: true, role: 'engineer' }));
  state.crew.set('guest-seat', new CrewSeatState({ displayName: 'Alex', connected: true, role: 'operator' }));
  return { ...state.toJSON(), orderedSeatIds: ['host-seat', 'guest-seat'] };
}

it.each(['http://localhost:5173', 'https://crew.example'])('marks the authoritative local seat and generates a public invite on %s', (origin) => {
  const markup = renderEntry(`${origin}/?sessionId=private&reconnectionToken=private#private`, {
    status: 'connected', roomId: 'internal-id', seatId: 'guest-seat', state: connectedRoom(),
  });
  expect(markup).toContain('You are <strong>Alex</strong>');
  expect(markup).toMatch(/Alex · Host · Engineer/);
  expect(markup).toMatch(/class="crew-roster-local"><span>Alex · You · Operator/);
  expect(markup).toContain('<label for="crew-display-name">Display name</label>');
  expect(markup).toContain('Save name');
  expect(markup).toContain('<label for="invite-room-code">Room code</label>');
  expect(markup).toMatch(/id="invite-room-code"[^>]*value="ABCD23"/);
  expect(markup).toContain('Copy room code');
  expect(markup).toContain('Copy invite link');
  expect(markup).toContain(`value="${origin}/?invite=ABCD23"`);
  expect(markup).not.toMatch(/internal-id|sessionId|reconnectionToken|private/);
});

it('waits for the local seat and room code instead of assigning the first crew member', () => {
  const markup = renderEntry('/', { status: 'connected', roomId: 'internal-id', state: undefined });
  expect(markup).toContain('Waiting to confirm your seat.');
  expect(markup).toContain('Waiting for the room code.');
  expect(markup).not.toContain('Copy room code');

  const withoutSeat = renderEntry('/', { status: 'connected', roomId: 'internal-id', state: connectedRoom() });
  expect(withoutSeat).not.toContain('crew-roster-local');
  expect(withoutSeat).not.toContain('Save name');
});

it('shows identity and code after a round without offering lobby-only editing or invite sharing', () => {
  const markup = renderEntry('/', {
    status: 'connected', roomId: 'internal-id', seatId: 'host-seat', state: connectedRoom('ended'),
  });
  expect(markup).toContain('You are <strong>Alex</strong>');
  expect(markup).toContain('Copy room code');
  expect(markup).not.toContain('Copy invite link');
  expect(markup).not.toContain('Save name');
  expect(markup).toContain('Return to lobby');
});
