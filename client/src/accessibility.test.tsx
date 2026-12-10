import type { MouseEvent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { CrewSeatState, ReactorEventState, SynchronizedRoomState } from '../../server/src/room-state.ts';
import { FocusableButton } from './focusable-button.tsx';
import { ReactorDashboard } from './reactor-dashboard.tsx';
import { newRoomMessages, RoomAnnouncements } from './room-announcements.tsx';

it('keeps unavailable buttons focusable and suppresses their default action and callback', () => {
  const onClick = vi.fn();
  const preventDefault = vi.fn();
  const event = { preventDefault } as unknown as MouseEvent<HTMLButtonElement>;
  const button = FocusableButton({ type: 'button', disabled: true, onClick, children: 'Cool reactor' });
  const markup = renderToStaticMarkup(button);
  expect(markup).toContain('aria-disabled="true"');
  expect(markup).not.toContain('tabindex');
  expect(markup).not.toContain(' disabled=');
  button.props.onClick(event);
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(onClick).not.toHaveBeenCalled();
  FocusableButton({ type: 'button', onClick }).props.onClick(event);
  expect(onClick).toHaveBeenCalledOnce();
});

it('announces new incidents, incoming requests and repair completion once by event sequence', () => {
  const state = new SynchronizedRoomState({ phase: 'active', roundId: 'live-round' });
  state.crew.set('alex', new CrewSeatState({ displayName: 'Alex' }));
  state.reactorEvents.push(
    new ReactorEventState({ sequence: 1, kind: 'round-started' }),
    new ReactorEventState({ sequence: 2, kind: 'incident-started', incident: 'cooling-malfunction' }),
    new ReactorEventState({ sequence: 2, kind: 'incident-started', incident: 'cooling-malfunction' }),
    new ReactorEventState({ sequence: 3, kind: 'request-opened', requestType: 'coordinated-repair', requestingSeatId: 'alex' }),
    new ReactorEventState({ sequence: 4, kind: 'request-opened', requestType: 'emergency-shutdown', requestingSeatId: 'local' }),
    new ReactorEventState({ sequence: 5, kind: 'critical-exposure-started' }),
    new ReactorEventState({ sequence: 6, kind: 'request-completed', requestType: 'coordinated-repair' }),
  );
  const snapshot = () => ({ ...state.toJSON(), orderedSeatIds: ['alex'] });
  const messages = newRoomMessages(snapshot(), 1, 'local');
  expect(messages.map(({ id }) => id)).toEqual(['live-round-2', 'live-round-3', 'live-round-5', 'live-round-6']);
  expect(messages.map(({ text }) => text)).toEqual([
    'Incident. Cooling malfunction. Adds 1 extra heat per tick.',
    'Coordinated repair requested by Alex. A different crew seat can confirm.',
    'Critical heat. The reactor is taking integrity damage.',
    'Coordinated repair complete. The mandatory objective is fulfilled.',
  ]);
  state.elapsedTicks++;
  state.temperature++;
  expect(newRoomMessages(snapshot(), 6, 'local')).toEqual([]);
  expect(renderToStaticMarkup(<RoomAnnouncements room={snapshot()} />)).toContain('role="status" aria-atomic="true"');
});

it('labels exact meter values and makes the active heading programmatically focusable', () => {
  const state = new SynchronizedRoomState({ phase: 'active', temperature: 81, energy: 16, integrity: 78 });
  const markup = renderToStaticMarkup(<ReactorDashboard room={{ ...state.toJSON(), orderedSeatIds: [] }} />);
  expect(markup).toContain('id="reactor-dashboard-title" tabindex="-1"');
  const meters = markup.match(/<meter [^>]+>/g) ?? [];
  expect(meters).toHaveLength(3);
  for (const [index, meter] of meters.entries()) {
    expect(meter).toContain(`aria-valuetext="${[81, 16, 78][index]} out of 100"`);
    const nameId = meter.match(/aria-labelledby="([^"]+)"/)?.[1];
    expect(markup).toContain(`<h3 id="${nameId}">${['Reactor temperature', 'Energy reserves', 'System integrity'][index]}</h3>`);
    expect(meter).toContain('aria-describedby=');
  }
  expect(markup).not.toContain('aria-live=');
});
