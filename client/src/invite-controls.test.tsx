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
  const rows = markup.match(/<li[^>]*>.*?<\/li>/g) ?? [];
  expect(rows[0]).toContain('>Host</span>');
  expect(rows[0]).toContain('>Engineer</p>');
  expect(rows[0]).not.toContain('>You</span>');
  expect(rows[1]).toContain('crew-roster-local');
  expect(rows[1]).toContain('>You</span>');
  expect(rows[1]).toContain('>Operator</p>');
  expect(markup).toContain('<label for="crew-display-name">Display name</label>');
  expect(markup).toContain('Save name');
  expect(markup).toContain('<label for="invite-room-code">Room code</label>');
  expect(markup).toMatch(/id="invite-room-code"[^>]*value="ABCD23"/);
  expect(markup).toContain('Copy room code');
  expect(markup).toContain('Copy invite link');
  expect(markup).toContain(`value="${origin}/?invite=ABCD23"`);
  expect(markup).not.toMatch(/internal-id|sessionId|reconnectionToken|private/);
});

it('renders human and bot states in the synchronized order and fills the remaining capacity', () => {
  const state = new SynchronizedRoomState({ crewSize: 4, hostSeatId: 'human' });
  state.crew.set('bot', new CrewSeatState({ displayName: 'Alpha Bot', role: 'engineer', isBot: true, ready: true }));
  state.crew.set('human', new CrewSeatState({ displayName: 'Zulu', connected: true }));
  const markup = renderEntry('/', {
    status: 'connected', roomId: 'room', seatId: 'human', state: { ...state.toJSON(), orderedSeatIds: ['human', 'bot'] },
  });
  expect(markup).toContain('2 of 4 seats occupied');
  const [human, bot, ...vacant] = markup.match(/<li[^>]*>.*?<\/li>/g) ?? [];
  expect(human).toContain('>Zulu</strong>');
  expect(human).toContain('>Human</span>');
  expect(human).toContain('>Connected</span>');
  expect(human).toContain('>Not ready</span>');
  expect(human).toContain('>No role selected</p>');
  expect(bot).toContain('>Alpha Bot</strong>');
  expect(bot).toContain('>Bot</span>');
  expect(bot).toContain('>Server-controlled</span>');
  expect(bot).toContain('>Ready</span>');
  expect(bot).toContain('aria-label="Remove Alpha Bot"');
  expect(vacant).toEqual([
    '<li class="crew-seat-vacant">Available seat</li>', '<li class="crew-seat-vacant">Available seat</li>',
  ]);
});

it('reflects fresh roles, readiness, connection state and host ownership without retaining a departed seat', () => {
  const state = new SynchronizedRoomState({ crewSize: 2, hostSeatId: 'first' });
  state.crew.set('first', new CrewSeatState({ displayName: 'Original host', connected: true }));
  const guest = new CrewSeatState({ displayName: 'Guest', role: 'operator', connected: true });
  state.crew.set('guest', guest);
  const render = (orderedSeatIds: string[]) => renderEntry('/', {
    status: 'connected', roomId: 'room', seatId: 'guest', state: { ...state.toJSON(), orderedSeatIds },
  });
  const before = render(['first', 'guest']);
  expect(before).toContain('2 of 2 seats occupied');
  expect(before).not.toContain('Available seat');
  expect(before.match(/<li class="crew-seat crew-roster-local">.*?<\/li>/)?.[0]).not.toContain('>Host</span>');

  guest.role = 'commander';
  guest.ready = true;
  state.crew.delete('first');
  state.hostSeatId = 'guest';
  const after = render(['guest']);
  const localRow = after.match(/<li class="crew-seat crew-roster-local">.*?<\/li>/)?.[0];
  expect(localRow).toContain('>You</span>');
  expect(localRow).toContain('>Host</span>');
  expect(localRow).toContain('>Ready</span>');
  expect(localRow).toContain('>Commander</p>');
  expect(after).toContain('1 of 2 seats occupied');
  expect(after).toContain('Available seat');
  expect(after).not.toContain('Original host');

  guest.connected = false;
  state.phase = 'active';
  const closed = render(['guest']);
  expect(closed).toContain('>Disconnected</span>');
  expect(closed).toContain('Vacant seat');
  expect(closed).not.toContain('Available seat');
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
