import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { CooperationRequestState, CrewSeatState, SynchronizedRoomState } from '../../server/src/room-state.ts';
import type { ActionAcknowledgement, PlayerRole, RoundIntent } from '../../shared/src/multiplayer.ts';
import { ReactorActionControls } from './reactor-action-controls.tsx';
import { getRoundActions, prepareRoundSubmission, submissionStatus } from './round-actions.ts';

function fixture(role: PlayerRole = 'engineer') {
  const state = new SynchronizedRoomState({ phase: 'active', roundId: 'live-round', elapsedTicks: 7, temperature: 80 });
  const local = new CrewSeatState({ displayName: 'Alex', role, connected: true });
  state.crew.set('local', local);
  state.crew.set('other', new CrewSeatState({ displayName: 'Sam', connected: true }));
  const snapshot = (lastActionAcknowledgement?: ActionAcknowledgement) => ({
    status: 'connected' as const, roomId: 'room', seatId: 'local', lastActionAcknowledgement,
    state: { ...state.toJSON(), orderedSeatIds: ['local', 'other'] },
  });
  const render = () => renderToStaticMarkup(<ReactorActionControls snapshot={snapshot()}
    connection={{ getSnapshot: snapshot, sendAction: vi.fn() }} />);
  return { state, local, snapshot, render };
}

it.each([
  ['engineer', 'Lowers temperature by 12.', 'cool'],
  ['operator', 'Restores 20 energy and raises temperature by 1.', 'route-power'],
  ['technician', 'Restores 14 integrity.', 'repair'],
  ['commander', 'Opens confirmation for 10 ticks through the deadline.', 'request-coordinated-repair'],
] as const)('shows the %s bonus and keeps basic actions available', (role, effect, specialized) => {
  const { snapshot, render } = fixture(role);
  const actions = getRoundActions(snapshot().state, 'local');
  expect(actions.basic.every((action) => !action.unavailable)).toBe(true);
  expect([...actions.basic, ...actions.repair].find((action) => action.specialized)?.kind).toBe(specialized);
  const markup = render();
  expect(markup).toContain(effect);
  expect(markup).toContain('Your specialty bonus');
  expect(markup).toContain('6 energy · 4-tick cooldown');
  expect(markup).toContain('0 energy · 6-tick cooldown');
  if (role === 'commander') expect(markup).toContain('Opens confirmation for 9 ticks');
});

it('uses authoritative eligibility ticks and correlates acknowledgements before releasing a submission', () => {
  const { state, local, snapshot, render } = fixture();
  const intent = { kind: 'cool' } as const;
  const submission = prepareRoundSubmission(snapshot(), 'live-round', 'player-action-1', intent);
  if (!submission) throw new Error('Expected cooling to be available');
  expect(submission.request).toEqual({ scope: 'round', roundId: 'live-round', requestId: 'player-action-1', intent });
  const ack = { scope: 'round', roundId: 'live-round', requestId: 'player-action-1', result: 'accepted' } as const;
  expect(submissionStatus(snapshot({ ...ack, roundId: 'stale-round' }), submission)?.pending).toBe(true);
  expect(submissionStatus(snapshot({ ...ack, requestId: 'other-action' }), submission)?.pending).toBe(true);
  expect(submissionStatus(snapshot(ack), submission)).toMatchObject({ pending: true });
  expect(submissionStatus(snapshot({ ...ack, result: 'rejected', code: 'insufficient-energy' }), submission))
    .toMatchObject({ pending: false, message: 'The reactor has insufficient energy.' });
  expect(state.energy).toBe(70);
  local.actionEligibleTicks.set('cool', 11);
  expect(submissionStatus(snapshot(ack), submission)).toMatchObject({ pending: false, message: 'Accepted by server.' });
  expect(render()).toContain('Cooldown · 4 ticks remaining');
  expect(prepareRoundSubmission(snapshot(), 'live-round', 'player-action-2', intent)).toBeUndefined();
  state.elapsedTicks = 11;
  expect(prepareRoundSubmission(snapshot(), 'live-round', 'player-action-2', intent)?.request.requestId).toBe('player-action-2');
});

it.each([
  ['coordinatedRepairRequest', 'confirm-coordinated-repair', 'Assist coordinated repair'],
  ['emergencyShutdownRequest', 'confirm-emergency-shutdown', 'Confirm emergency shutdown'],
] as const)('renders %s with its requester and only lets a distinct seat confirm the current request', (field, kind, label) => {
  const { state, snapshot, render } = fixture();
  const intent: RoundIntent = { kind, cooperationRequestId: 'server-request' };
  state[field] = new CooperationRequestState({ id: 'server-request', requestingSeatId: 'local', lastEligibleTick: 10 });
  expect(render()).toContain('You opened this request.');
  expect(render()).toContain('Another crew seat must confirm your request.');
  expect(render()).toMatch(new RegExp(`<button[^>]*aria-disabled="true">.*?</svg>${label}</button>`));
  expect(prepareRoundSubmission(snapshot(), 'live-round', 'confirm-1', intent)).toBeUndefined();

  state[field].requestingSeatId = 'other';
  expect(render()).toContain('Opened by Sam. 3 ticks until the inclusive confirmation deadline.');
  expect(render()).toContain('Required to win.');
  expect(prepareRoundSubmission(snapshot(), 'live-round', 'confirm-2', intent)?.request.intent).toEqual(intent);
  expect(prepareRoundSubmission(snapshot(), 'live-round', 'confirm-3', { kind, cooperationRequestId: 'old' })).toBeUndefined();
  state.elapsedTicks = 10;
  expect(render()).toContain('Last eligible tick for confirmation.');
  expect(prepareRoundSubmission(snapshot(), 'live-round', 'confirm-4', intent)).toBeDefined();
  state.elapsedTicks = 11;
  expect(prepareRoundSubmission(snapshot(), 'live-round', 'confirm-5', intent)).toBeUndefined();
});

it('uses distinct action identities and keeps availability readable without color', () => {
  const { state, local, render } = fixture();
  local.actionEligibleTicks.set('cool', 11);
  state.energy = 7;
  const markup = render();
  expect(markup).toContain('data-system="cooling" data-state="cooldown"');
  expect(markup).toContain('Cooldown · 4 ticks remaining');
  expect(markup).toContain('data-system="power" data-state="available"');
  expect(markup).toContain('data-system="repair" data-state="disabled"');
  expect(markup).toContain('Requires 8 energy.');
  expect(markup).toContain('data-system="cooperation"');
  expect(markup).toContain('data-system="emergency" data-state="critical"');
  expect(markup).toContain('Available at critical heat');
  expect(markup.match(/<svg viewBox="0 0 24 24" aria-hidden="true">/g)).toHaveLength(7);
});

it('blocks stale rounds, unavailable connections, disconnected seats and terminal actions', () => {
  const { state, local, snapshot, render } = fixture();
  const intent = { kind: 'route-power' } as const;
  expect(prepareRoundSubmission(snapshot(), 'stale-round', 'test-1', intent)).toBeUndefined();
  expect(prepareRoundSubmission({ status: 'leaving' }, 'live-round', 'test-2', intent)).toBeUndefined();
  expect(prepareRoundSubmission({ ...snapshot(), error: 'Connection unavailable' }, 'live-round', 'test-3', intent)).toBeUndefined();
  local.connected = false;
  expect(prepareRoundSubmission(snapshot(), 'live-round', 'test-4', intent)).toBeUndefined();
  local.connected = true;
  state.phase = 'ended';
  expect(render()).toBe('');
  expect(prepareRoundSubmission(snapshot(), 'live-round', 'test-5', intent)).toBeUndefined();
});
