import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { CooperationRequestState, createRoundSummaryState, CrewSeatState, SynchronizedRoomState } from '../../server/src/room-state.ts';
import { startMultiplayerHarness } from '../../server/test/multiplayer-harness.ts';
import type { ActionRejectionCode, LobbyIntent, RoundOutcome } from '../../shared/src/multiplayer.ts';
import { connectionProblem } from './connection-errors.ts';
import { InviteControls } from './invite-controls.tsx';
import * as roomConnection from './room-connection.ts';
import { replayIntent } from './round-results.tsx';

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
  expect(markup.match(/type="submit" aria-disabled="true"/g)).toHaveLength(2);
  expect(markup).toMatch(/<select[^>]*aria-disabled="true"/);
  expect(markup).toMatch(/<input[^>]*readOnly=""/);
});

it('announces saved-seat recovery and locks matchmaking during reload', () => {
  const markup = renderEntry('/', { status: 'restoring' });
  expect(markup).toContain('role="status" aria-atomic="true"><strong>Restoring previous session…');
  expect(markup.match(/type="submit" aria-disabled="true"/g)).toHaveLength(2);
});

it.each(['room-full', 'room-unavailable', 'network-unavailable'] as const)(
  'presents the %s error and enables retry',
  (errorCode) => {
    const snapshot = { status: 'error', ...connectionProblem(errorCode) } as const;
    const markup = renderEntry('/', snapshot);
    expect(markup).toContain(`role="alert">${snapshot.error}`);
    expect(markup).not.toContain('aria-disabled="true"');
  },
);

function connectedRoom(phase: 'lobby' | 'active' | 'ended' = 'lobby') {
  const state = new SynchronizedRoomState({ phase, roundId: 'live-round', roomCode: 'ABCD23', hostSeatId: 'host-seat' });
  state.crew.set('host-seat', new CrewSeatState({ displayName: 'Alex', connected: true, role: 'engineer' }));
  state.crew.set('guest-seat', new CrewSeatState({ displayName: 'Alex', connected: true, role: 'operator' }));
  return { ...state.toJSON(), orderedSeatIds: ['host-seat', 'guest-seat'] };
}

it('shows only last received telemetry during automatic recovery, then restores live controls', () => {
  const state = { ...connectedRoom('active'), temperature: 81, elapsedTicks: 10 };
  const stale = renderEntry('/', { status: 'reconnecting', lastState: state, seatId: 'host-seat' });
  expect(stale).toContain('role="status" aria-atomic="true"><strong>Disconnected. Reconnecting automatically…');
  expect(stale).toContain('holds eligible seats for 30 seconds after it detects the drop');
  expect(stale).toContain('Stop reconnecting and return to room entry');
  expect(stale).toContain('Stale reactor telemetry');
  expect(stale).toContain('value="81"');
  expect(stale).not.toMatch(/role="timer"|Cool reactor|Start round|Save name|Join room/);

  const connected = { status: 'connected', roomId: 'room', seatId: 'host-seat', state } as const;
  expect(renderEntry('/', connected)).toContain('role="status" aria-atomic="true"><strong>Connected');
  const restored = renderEntry('/', {
    ...connected, restored: true, state: { ...state, temperature: 70, elapsedTicks: 12, cooperationComplete: true },
  });
  expect(restored).toContain('role="status" aria-atomic="true"><strong>Connection restored');
  expect(restored).toContain('value="70"');
  expect(restored).toContain('>02:48</strong>');
  expect(restored).toContain('Complete</p>');
  expect(restored).toContain('Cool reactor</button>');
  expect(restored).not.toContain('Stale reactor telemetry');
});

it('withholds lobby actions during recovery and offers room entry when the session is unavailable', () => {
  const reconnecting = renderEntry('/', { status: 'reconnecting', lastState: connectedRoom() });
  expect(reconnecting).not.toMatch(/Start round|Save name|Join room|Add bot/);
  const expired = renderEntry('/?invite=ABC234', { status: 'unavailable', reason: 'reservation-unavailable' });
  expect(expired).toContain('role="status" aria-atomic="true"><strong>Session unavailable');
  expect(expired).toContain('reservation or recovery credential may have expired');
  expect(expired).toContain('If a bot has taken over your seat');
  expect(expired).toMatch(/id="recovery-exit"[^>]*>Return to room entry/);
  expect(expired).not.toMatch(/type="submit"|Reactor telemetry/);
  expect(renderEntry('/', { status: 'unavailable', reason: 'connection-lost' })).toContain('Check your network before joining again');
});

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

it('keeps the terminal screen visible while the matching summary synchronizes', () => {
  const markup = renderEntry('/', {
    status: 'connected', roomId: 'internal-id', seatId: 'host-seat', state: connectedRoom('ended'),
  });
  expect(markup).toContain('Mission results');
  expect(markup).toContain('Waiting for the final mission summary.');
  expect(markup).not.toContain('Final team score');
  expect(markup).toContain('Copy room code');
  expect(markup).not.toContain('Copy invite link');
  expect(markup).not.toContain('Save name');
  expect(markup).toMatch(/<button[^>]+aria-disabled="true">Play Again<\/button>/);
  expect(markup).toContain('Leave room');
});

function finishedRoom(outcome: RoundOutcome) {
  const roundSummary = createRoundSummaryState({
    roundId: 'live-round', outcome, elapsedTicks: 77, cooperationComplete: true,
    finalResources: { temperature: 48, energy: 26, integrity: 78 }, finalScore: 413,
    scoreBreakdown: { survival: 128, integrity: 156, energy: 26, stability: 52, cooperation: 100, victory: 0 },
    crew: [
      { seatId: 'host-seat', displayName: 'Original host', role: 'engineer', isBot: false },
      { seatId: 'bot-seat', displayName: 'Launch bot', role: 'technician', isBot: true },
    ],
  }).toJSON();
  return { ...connectedRoom('ended'), roundSummary };
}

it.each([
  ['victory', 'stabilized', 'The crew stabilized the reactor and completed coordinated repair.'],
  ['defeat', 'meltdown', 'Reactor temperature reached the meltdown limit.'],
  ['defeat', 'system-failure', 'System integrity fell to zero.'],
  ['defeat', 'unstable-reactor', 'The reactor was outside safe operating limits when time expired.'],
  ['defeat', 'cooperation-incomplete', 'Time expired before the crew completed mandatory coordinated repair.'],
] as const)('presents the authoritative %s outcome for %s', (result, reason, message) => {
  const outcome = { result, reason } as RoundOutcome;
  const snapshot = { status: 'connected', roomId: 'internal-id', seatId: 'host-seat', state: finishedRoom(outcome) } as const;
  const markup = renderEntry('/', snapshot);
  expect(markup).toContain(`data-outcome="${result}"`);
  expect(markup).toContain(result === 'victory' ? '>Victory</p>' : '>Defeat</p>');
  expect(markup).toContain(message);
  expect(markup).toContain('<strong>413</strong> / 1000');
  expect(markup).toContain('Score breakdown');
  for (const value of ['128 pts', '156 pts', '26 pts', '52 pts', '100 pts', '0 pts',
    '48 / 100', '26 / 100', '78 / 100', '01:17', 'Completed']) expect(markup).toContain(value);
  expect(markup).toContain('Original host');
  expect(markup).toContain('Launch bot');
  expect(markup).toContain('>Technician</p>');
  expect(markup).toContain('>Bot</span>');
  expect(markup).toContain('>Human</span>');
  expect(markup).not.toContain('>Alex</strong>');
});

it('allows replay only for the current host and ignores a previous summary outside its terminal phase', () => {
  const state = finishedRoom({ result: 'defeat', reason: 'meltdown' });
  const host = { status: 'connected', roomId: 'internal-id', seatId: 'host-seat', state } as const;
  const guest = { ...host, seatId: 'guest-seat' };
  expect(replayIntent(host, state.roundId)).toEqual({ kind: 'replay', roundId: 'live-round' });
  expect(replayIntent(host, 'old-round')).toBeUndefined();
  expect(replayIntent(guest, state.roundId)).toBeUndefined();
  expect(replayIntent({ ...host, error: 'Connection unavailable' }, state.roundId)).toBeUndefined();
  expect(renderEntry('/', guest)).toContain('Waiting for the host to return the crew to the lobby.');
  expect(renderEntry('/', guest)).not.toContain('Play Again');
  expect(renderEntry('/', host)).toMatch(/<button class="results-replay-button" type="button">Play Again<\/button>/);

  const stale = { ...host, state: { ...state, roundId: 'new-round' } };
  expect(renderEntry('/', stale)).toContain('Waiting for the final mission summary.');
  expect(renderEntry('/', stale)).not.toContain('413');
  expect(replayIntent(stale, 'new-round')).toBeUndefined();
  const lobby = renderEntry('/', { ...host, state: { ...state, phase: 'lobby' } });
  expect(lobby).toContain('https://reactor.example/?invite=ABCD23');
  expect(lobby).toContain('>Start round</button>');
  expect(lobby).not.toMatch(/Mission results|Play Again|Cool reactor/);
  const active = renderEntry('/', { ...host, state: { ...state, phase: 'active', roundId: 'new-round' } });
  expect(active).toContain('Reactor dashboard');
  expect(active).not.toMatch(/Mission results|Play Again|413/);
});

it('describes all specialties and marks the local selection and unavailable roles', () => {
  const markup = renderEntry('/', {
    status: 'connected', roomId: 'room', seatId: 'host-seat', state: connectedRoom(),
  });
  expect(markup).toContain('Cooling lowers reactor temperature by 12.');
  expect(markup).toContain('Power routing restores 20 energy.');
  expect(markup).toContain('System repair restores 14 integrity.');
  expect(markup).toContain('10 ticks to confirm your coordinated repair requests and 9 to confirm emergency shutdown requests.');
  expect(markup).toMatch(/class="lobby-role-choice" aria-pressed="true" aria-disabled="true"><strong>Engineer<\/strong>/);
  expect(markup).toContain('class="lobby-role-availability">Your specialty');
  expect(markup).toMatch(/class="lobby-role-choice" aria-pressed="false" aria-disabled="true"><strong>Operator<\/strong>/);
  expect(markup).toContain('class="lobby-role-availability">Taken by Alex');
  expect(markup).toMatch(/class="lobby-role-choice" aria-pressed="false"><strong>Technician<\/strong>/);
  expect(markup).toContain('class="lobby-role-availability">Available');
});

it('reflects synchronized bot ownership, readiness and a successful host launch', async () => {
  const harness = await startMultiplayerHarness({});
  const host = roomConnection.createRoomConnection(harness.origin);
  const guest = roomConnection.createRoomConnection(harness.origin);
  let actionIndex = 0;
  async function act(connection: typeof host, intent: LobbyIntent, rejection?: ActionRejectionCode) {
    const requestId = `lobby-test-${++actionIndex}`;
    expect(connection.sendAction({ requestId, scope: 'lobby', intent })).toBe(true);
    await vi.waitFor(() => expect(connection.getSnapshot()).toMatchObject({
      lastActionAcknowledgement: rejection
        ? { requestId, result: 'rejected', code: rejection }
        : { requestId, result: 'accepted' },
    }));
  }
  try {
    expect(await host.create(3)).toBe(true);
    await vi.waitFor(() => expect(host.getSnapshot()).toMatchObject({ state: { roomCode: expect.any(String) } }));
    const initial = host.getSnapshot();
    if (initial.status !== 'connected' || !initial.state?.roomCode) throw new Error('Expected an invite');
    expect(await guest.joinByCode(initial.state.roomCode)).toBe(true);
    await vi.waitFor(() => {
      expect(host.getSnapshot()).toMatchObject({ seatId: expect.any(String), state: { orderedSeatIds: expect.any(Array) } });
      expect(guest.getSnapshot()).toMatchObject({ seatId: expect.any(String) });
      expect(renderEntry('/', host.getSnapshot())).toContain('2 of 3 seats occupied');
    });

    let markup = renderEntry('/', host.getSnapshot());
    expect(markup).toContain('Each human player must choose a specialty.');
    expect(markup).toMatch(/aria-describedby="ready-requirement"[^>]*>Ready<\/button>/);
    expect(markup).toMatch(/aria-describedby="launch-status" aria-disabled="true">Start round/);
    await act(host, { kind: 'add-bot' });
    await vi.waitFor(() => {
      const hostView = renderEntry('/', host.getSnapshot());
      const guestView = renderEntry('/', guest.getSnapshot());
      expect(hostView).toContain('aria-label="Remove Bot 3"');
      expect(hostView).toMatch(/aria-disabled="true">Add bot<\/button>/);
      expect(guestView).toContain('3 of 3 seats occupied');
      expect(guestView).toMatch(/<strong>Engineer<\/strong><span class="lobby-role-bonus">[^<]+<\/span><span class="lobby-role-availability">Taken by Bot 3<\/span>/);
      expect(guestView).not.toContain('aria-label="Remove Bot 3"');
      expect(guestView).not.toContain('>Add bot</button>');
      expect(guestView).not.toContain('>Start round</button>');
      expect(guestView).toContain('Only the host can add or remove bots and start the round.');
    });

    await act(host, { kind: 'select-role', role: 'operator' });
    await act(guest, { kind: 'select-role', role: 'technician' });
    await act(guest, { kind: 'set-ready', ready: true });
    await vi.waitFor(() => {
      markup = renderEntry('/', host.getSnapshot());
      expect(markup).toContain('1 of 2 human players ready.');
      expect(markup).toMatch(/aria-describedby="launch-status" aria-disabled="true">Start round/);
    });
    await act(guest, { kind: 'select-role', role: 'commander' });
    await vi.waitFor(() => {
      expect(renderEntry('/', host.getSnapshot())).toContain('0 of 2 human players ready.');
      expect(renderEntry('/', guest.getSnapshot())).toMatch(/aria-pressed="true" aria-disabled="true">Not ready<\/button>/);
    });
    await act(host, { kind: 'set-ready', ready: true });
    await act(guest, { kind: 'set-ready', ready: true });
    await act(guest, { kind: 'launch-round' }, 'host-required');
    await vi.waitFor(() => {
      expect(renderEntry('/', host.getSnapshot())).toMatch(/aria-describedby="launch-status">Start round/);
      expect(renderEntry('/', guest.getSnapshot())).toContain('All human players are ready.');
    });

    await act(host, { kind: 'launch-round' });
    await vi.waitFor(() => {
      const launched = host.getSnapshot();
      expect(launched).toMatchObject({ state: { phase: 'active', roundId: expect.any(String) } });
      if (launched.status !== 'connected') throw new Error('Expected the host to remain connected');
      for (const connection of [host, guest]) {
        expect(connection.getSnapshot()).toMatchObject({ state: { phase: 'active', roundId: launched.state?.roundId } });
        const active = renderEntry('/', connection.getSnapshot());
        expect(active).toContain('Reactor dashboard');
        expect(active).not.toContain('>Start round</button>');
        expect(active).not.toContain('Copy invite link');
        expect(active).toContain('>Bot 3</strong>');
      }
    });
  } finally {
    await Promise.all([host.leave(), guest.leave()]);
    await harness.close();
  }
});

it('renders snapshot countdowns, exact resources, exposure, repair and incidents only during play', () => {
  const state = new SynchronizedRoomState({ phase: 'lobby', durationTicks: 180 });
  const render = (seatId?: string) => renderEntry('/', {
    status: 'connected', roomId: 'room', seatId, state: { ...state.toJSON(), orderedSeatIds: [] },
  });
  expect(render()).not.toContain('Reactor dashboard');

  state.phase = 'active';
  expect(render()).toContain('>03:00</strong>');
  expect(render()).toContain('No active incident');
  expect(render()).toContain('Required to win: Coordinated repair');
  expect(render()).toContain('Request needed');
  expect(render()).toContain('have a different crew seat confirm it');

  state.elapsedTicks = 121;
  state.temperature = 80;
  state.energy = 0;
  state.integrity = 59;
  state.criticalExposureTicks = 3;
  state.activeIncident = 'structural-instability';
  state.coordinatedRepairRequest = new CooperationRequestState({ requestingSeatId: 'crew', lastEligibleTick: 129 });
  state.crew.set('crew', new CrewSeatState({ displayName: 'Alex' }));
  const active = render();
  expect(active).toContain('>00:59</strong>');
  for (const value of [80, 0, 59]) {
    expect(active).toContain(`<meter min="0" max="100" value="${value}"`);
    expect(active).toContain(`>${value}<span> / 100</span>`);
  }
  expect(active.match(/>Critical<\/span>/g)).toHaveLength(2);
  expect(active.match(/>Warning<\/span>/g)).toHaveLength(1);
  expect(active).toContain('3 consecutive ticks');
  expect(active).toContain('Awaiting confirmation');
  expect(active).toContain('Requested by Alex.');
  expect(active).toContain('Use Assist coordinated repair');
  expect(render('crew')).toContain('Ask another crew seat to confirm.');
  expect(render('crew')).not.toContain('Use Assist coordinated repair');
  expect(active).toContain('through round tick 129');
  expect(active).toContain('Structural instability');
  expect(active).not.toContain('00:00 remaining');

  state.incidentExpirationTick = 125;
  state.cooperationComplete = true;
  state.coordinatedRepairRequest = undefined;
  expect(render()).toContain('00:04 remaining');
  expect(render()).toContain('Complete</p>');
  expect(render()).not.toContain('Use Assist coordinated repair');

  state.phase = 'ended';
  expect(render()).toContain('Round ended.');
  expect(render()).not.toContain('Reactor dashboard');
  state.phase = 'lobby';
  expect(render()).not.toContain('Reactor dashboard');
});

it.each([
  [65, 20, 60, ['Stable', 'Stable', 'Stable']],
  [66, 19, 1, ['Warning', 'Warning', 'Warning']],
  [79, 1, 0, ['Warning', 'Warning', 'Critical']],
  [80, 0, 60, ['Critical', 'Critical', 'Stable']],
] as const)('labels resource conditions at %i / %i / %i', (temperature, energy, integrity, conditions) => {
  const markup = renderEntry('/', {
    status: 'connected', roomId: 'room', state: { ...connectedRoom('active'), temperature, energy, integrity },
  });
  expect([...markup.matchAll(/class="resource-condition"[^>]*>(\w+)<\/span>/g)].map((match) => match[1]))
    .toEqual(conditions);
});
