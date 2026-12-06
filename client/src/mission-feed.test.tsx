import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { CrewSeatState, ReactorEventState, SynchronizedRoomState } from '../../server/src/room-state.ts';
import { MissionFeed, MISSION_FEED_LIMIT, type ActionFeedback } from './mission-feed.tsx';
import { ReactorDashboard } from './reactor-dashboard.tsx';
import { rejectionMessage, roundActionReply, type RoundSubmission } from './round-actions.ts';

function fixture() {
  const state = new SynchronizedRoomState({ phase: 'active', roundId: 'live-round', elapsedTicks: 45 });
  state.crew.set('alex', new CrewSeatState({ displayName: 'Alex' }));
  const snapshot = () => ({ ...state.toJSON(), orderedSeatIds: ['alex'] });
  const renderFeed = (actions: ActionFeedback[] = []) => renderToStaticMarkup(<MissionFeed room={snapshot()} actions={actions} />);
  const renderDashboard = () => renderToStaticMarkup(<ReactorDashboard room={snapshot()} />);
  return { state, snapshot, renderFeed, renderDashboard };
}

it('shows synchronized incident transitions, countdown and documented critical effects', () => {
  const { state, renderDashboard } = fixture();
  expect(renderDashboard()).toContain('No active incident');
  state.activeIncident = 'cooling-malfunction';
  state.incidentExpirationTick = 50;
  state.temperature = 79;
  const warningHeat = renderDashboard();
  expect(warningHeat).toContain('Cooling malfunction');
  expect(warningHeat).toContain('class="reactor-diagram" data-condition="Warning"');
  expect(warningHeat).toContain('stroke-dasharray="79 100"');
  expect(renderDashboard()).toContain('Adds 1 extra heat per tick.');
  expect(renderDashboard()).toContain('00:05 remaining');
  expect(renderDashboard()).not.toContain('Critical heat.</strong>');
  state.elapsedTicks = 49;
  state.temperature = 80;
  state.energy = 0;
  const warning = renderDashboard();
  expect(warning).toContain('00:01 remaining');
  expect(warning).toContain('Heat at 80 or above costs 2 integrity per tick.');
  expect(warning).toContain('An empty reserve costs 1 integrity per tick.');
  expect(warning).toContain('class="dashboard-header" data-critical="true"');
  expect(warning).toContain('Critical heat · Energy depleted');
  expect(warning).toContain('class="reactor-diagram" data-condition="Critical"');
  expect(warning).toContain('stroke-dasharray="80 100"');
  expect(warning).not.toMatch(/role="alert"|aria-live=/);
  state.activeIncident = undefined;
  state.incidentExpirationTick = undefined;
  expect(renderDashboard()).toContain('No active incident');
  expect(renderDashboard()).not.toContain('Adds 1 extra heat per tick.');
});

it('orders incidents, cooperation and private results chronologically without duplicate entries or live announcements', () => {
  const { state, renderFeed } = fixture();
  function event(data: ConstructorParameters<typeof ReactorEventState>[0]) {
    state.reactorEvents.push(new ReactorEventState(data));
  }
  event({ kind: 'incident-ended', incident: 'cooling-malfunction', tick: 50, sequence: 5 });
  event({ kind: 'request-completed', requestType: 'coordinated-repair', requestingSeatId: 'alex', tick: 40, sequence: 3 });
  event({ kind: 'request-opened', requestType: 'coordinated-repair', requestingSeatId: 'alex', tick: 39, sequence: 1 });
  event({ kind: 'incident-started', incident: 'cooling-malfunction', tick: 40, sequence: 2 });
  event({ kind: 'request-completed', requestType: 'emergency-shutdown', tick: 43, sequence: 4 });
  event({ kind: 'incident-started', incident: 'cooling-malfunction', tick: 40, sequence: 2 });
  const accepted: ActionFeedback = {
    roundId: 'live-round', requestId: 'p-1', receivedAtTick: 41, result: 'accepted', message: 'Route power accepted.',
  };
  const rejected: ActionFeedback = {
    roundId: 'live-round', requestId: 'p-2', receivedAtTick: 42, result: 'rejected', message: 'The reactor has insufficient energy.',
  };
  const markup = renderFeed([accepted, rejected, rejected]);
  const messages = ['Coordinated repair requested by Alex.', 'Cooling malfunction started.',
    'Coordinated repair completed with assistance.', 'Route power accepted.', 'The reactor has insufficient energy.',
    'Emergency shutdown confirmed.', 'Cooling malfunction ended.'];
  const positions = messages.map((message) => markup.indexOf(message));
  expect(positions.every((position) => position >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(markup.match(/<li>/g)).toHaveLength(messages.length);
  expect(markup).toContain('>Action</span>');
  expect(markup).toContain('>Rejection</span>');
  expect(markup).not.toMatch(/role="log"|role="status"|aria-live=/);
  expect(renderFeed([accepted, rejected, rejected])).toBe(markup);
});

it('bounds the visible feed and drops old private results when a new round starts', () => {
  const { state, renderFeed } = fixture();
  for (let tick = 0; tick <= MISSION_FEED_LIMIT; tick++) {
    state.reactorEvents.push(new ReactorEventState({ kind: 'critical-exposure-started', tick, sequence: tick + 1 }));
  }
  const previous: ActionFeedback = {
    roundId: 'live-round', requestId: 'p-1', receivedAtTick: 45, result: 'accepted', message: 'Previous round action.',
  };
  expect(renderFeed([previous]).match(/<li>/g)).toHaveLength(MISSION_FEED_LIMIT);
  expect(renderFeed([previous])).not.toContain('Tick 0</span>');
  state.phase = 'lobby';
  expect(renderFeed([previous])).toBe('');
  state.phase = 'active';
  state.roundId = 'new-round';
  state.reactorEvents.clear();
  state.reactorEvents.push(new ReactorEventState({ kind: 'round-started', tick: 0, sequence: 1 }));
  const next = renderFeed([previous, { ...previous, roundId: 'new-round', receivedAtTick: 0, message: 'New round action.' }]);
  expect(next).toContain('Round started.');
  expect(next).toContain('New round action.');
  expect(next).not.toContain('Previous round action.');
  expect(next).not.toContain('Critical heat exposure began.');
});

it('correlates accepted and rejected replies with the current submission and round', () => {
  const { state, snapshot } = fixture();
  const submission: RoundSubmission = {
    request: { scope: 'round', roundId: 'live-round', requestId: 'p-1', intent: { kind: 'cool' } },
  };
  const reply = { scope: 'round', roundId: 'live-round', requestId: 'p-1', result: 'accepted' } as const;
  const connected = { status: 'connected', roomId: 'room-1' } as const;
  expect(roundActionReply({ ...connected, state: snapshot(), lastActionAcknowledgement: reply }, submission)).toEqual(reply);
  const rejected = { ...reply, result: 'rejected', code: 'on-cooldown' } as const;
  expect(roundActionReply({ ...connected, state: snapshot(), lastActionAcknowledgement: rejected }, submission)).toEqual(rejected);
  state.roundId = 'new-round';
  expect(roundActionReply({ ...connected, state: snapshot(), lastActionAcknowledgement: reply }, submission)).toBeUndefined();
  expect(rejectionMessage('on-cooldown')).toMatch(/cooldown/);
  expect(rejectionMessage('insufficient-energy')).toMatch(/insufficient energy/);
  expect(rejectionMessage('repair-request-not-active')).toMatch(/confirmation window expired/);
  expect(rejectionMessage('shutdown-request-not-active')).toMatch(/confirmation window expired/);
  expect(rejectionMessage('same-seat')).toMatch(/different crew seat/);
});
