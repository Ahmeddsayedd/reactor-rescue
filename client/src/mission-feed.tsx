import { stationIncidents } from './reactor-incidents.ts';
import type { RoomSnapshot } from './room-connection.ts';

export const MISSION_FEED_LIMIT = 10;

export type ActionFeedback = {
  roundId: string;
  requestId: string;
  receivedAtTick: number;
  result: 'accepted' | 'rejected';
  message: string;
};

type ReactorEvent = RoomSnapshot['reactorEvents'][number];

function describeEvent(event: ReactorEvent, crew: RoomSnapshot['crew']) {
  switch (event.kind) {
    case 'round-started':
      return { label: 'Round', message: 'Round started.' };
    case 'round-ended':
      return { label: 'Round', message: 'Round ended.' };
    case 'incident-started':
    case 'incident-ended': {
      if (!event.incident) return;
      const { name } = stationIncidents[event.incident];
      return { label: 'Incident', message: `${name} ${event.kind === 'incident-started' ? 'started' : 'ended'}.` };
    }
    case 'critical-exposure-started':
      return { label: 'Warning', message: 'Critical heat exposure began.' };
    case 'critical-exposure-cleared':
      return { label: 'Warning', message: 'Critical heat exposure cleared.' };
    case 'request-opened':
    case 'request-expired':
    case 'request-completed': {
      if (!event.requestType) return;
      const repair = event.requestType === 'coordinated-repair';
      const name = repair ? 'Coordinated repair' : 'Emergency shutdown';
      const requester = event.requestingSeatId && crew[event.requestingSeatId]?.displayName;
      if (event.kind === 'request-opened') {
        return { label: 'Cooperation', message: `${name} ${repair ? 'requested' : 'armed'}${requester ? ` by ${requester}` : ''}.` };
      }
      if (event.kind === 'request-expired') {
        return { label: 'Cooperation', message: `${name} confirmation window expired.` };
      }
      return {
        label: 'Cooperation',
        message: repair ? 'Coordinated repair completed with assistance.' : 'Emergency shutdown confirmed.',
      };
    }
  }
}

export function MissionFeed({ room, actions }: { room: RoomSnapshot; actions: readonly ActionFeedback[] }) {
  if (room.phase !== 'active' || !room.roundId) return null;

  const entries = new Map<string, { tick: number; label: string; message: string; local?: boolean }>();
  const orderedEvents = [...room.reactorEvents].sort((a, b) => a.sequence - b.sequence);
  for (const event of orderedEvents) {
    const description = describeEvent(event, room.crew);
    if (description) entries.set(`event-${event.sequence}`, { tick: event.tick, ...description });
  }
  for (const action of actions) {
    if (action.roundId !== room.roundId) continue;
    entries.set(`action-${action.requestId}`, {
      tick: action.receivedAtTick, label: action.result === 'accepted' ? 'Action' : 'Rejection',
      message: action.message, local: true,
    });
  }
  const visible = [...entries].sort(([, a], [, b]) => a.tick - b.tick).slice(-MISSION_FEED_LIMIT);

  return <section className="dashboard-card mission-feed" aria-labelledby="mission-feed-title">
    <h2 id="mission-feed-title">Mission feed</h2>
    {visible.length ? <ol role="list">
      {visible.map(([id, entry]) => <li key={id}>
        <span className="mission-feed-tick">{entry.local ? 'Received at tick' : 'Tick'} {entry.tick}</span>
        <span className="mission-feed-label">{entry.label}</span>
        <span>{entry.message}</span>
      </li>)}
    </ol> : <p className="dashboard-muted">Waiting for mission events.</p>}
  </section>;
}
