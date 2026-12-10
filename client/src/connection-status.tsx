import { DISCONNECTED_SEAT_GRACE_MS } from '../../shared/src/multiplayer.ts';
import type { useRoomConnection } from './room-connection.ts';

type Snapshot = ReturnType<typeof useRoomConnection>;

export function ConnectionStatus({ snapshot }: { snapshot: Snapshot }) {
  const { status } = snapshot;
  const graceSeconds = DISCONNECTED_SEAT_GRACE_MS / 1_000;
  let title = '';
  let detail = '';
  switch (status) {
    case 'connected':
      title = snapshot.restored ? 'Connection restored' : 'Connected';
      if (snapshot.restored) detail = 'Your seat and current room state are synchronized.';
      break;
    case 'reconnecting':
      title = 'Disconnected. Reconnecting automatically…';
      detail = `Check your network and keep this page open. The server holds eligible seats for ${graceSeconds} seconds after it detects the drop. Room actions resume after synchronization.`;
      break;
    case 'restoring':
      title = 'Restoring previous session…';
      detail = 'Checking your saved seat with the server.';
      break;
    case 'unavailable':
      title = 'Session unavailable';
      detail = snapshot.reason === 'reservation-unavailable'
        ? 'The saved seat could not be reclaimed. Its reservation or recovery credential may have expired.'
        : 'The connection could not be restored. Check your network before joining again.';
      detail += ' If a bot has taken over your seat, that replacement is permanent for this round. Joining from room entry starts a new session.';
      break;
  }
  return <div className="connection-status" data-connection={status} role="status" aria-atomic="true">
    {title && <><strong>{title}</strong>{detail && <p>{detail}</p>}</>}
  </div>;
}
