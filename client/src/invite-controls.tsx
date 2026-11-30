import { useState } from 'react';
import { DEFAULT_CREW_SIZE, type CrewSize } from '../../shared/src/multiplayer.ts';
import { connectionProblem } from './connection-errors.ts';
import { createInviteLink, readInviteLink } from './invite-link.ts';
import { createRoomConnection, useRoomConnection } from './room-connection.ts';

function ShareInvite({ link }: { link: string }) {
  const [message, setMessage] = useState('');

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setMessage('Invite link copied.');
    } catch {
      setMessage('Select the link and copy it manually.');
    }
  }

  return (
    <div className="invite-share">
      <label htmlFor="invite-link">Invite link</label>
      <input id="invite-link" value={link} readOnly onFocus={(event) => event.currentTarget.select()} />
      <button type="button" onClick={() => void copy()}>Copy invite link</button>
      <span role="status">{message}</span>
    </div>
  );
}

export function InviteControls({ page }: { page: URL }) {
  const invite = readInviteLink(page);
  const [connection] = useState(createRoomConnection);
  const [crewSize, setCrewSize] = useState<CrewSize>(DEFAULT_CREW_SIZE);
  const snapshot = useRoomConnection(connection);

  if (invite.status === 'invalid') {
    return <div className="invite-controls">
      <p role="alert">{connectionProblem('invalid-room-code').error}</p>
      <a href="/">Return to Reactor Rescue</a>
    </div>;
  }

  if (snapshot.status === 'connected') {
    const state = snapshot.state;
    const code = state?.roomCode;
    return <div className="invite-controls">
      <p role="status">{code ? `Joined room ${code}.` : 'Connected. Waiting for room code.'}</p>
      {snapshot.error && <p role="alert">{snapshot.error}</p>}
      {state && state.orderedSeatIds.length > 0 && <ul className="crew-roster" aria-label="Crew roster">
        {state.orderedSeatIds.map((seatId) => {
          const seat = state.crew[seatId];
          return seat && <li key={seatId}>
            <span>{seat.displayName}</span>
            <span>{seat.connected ? 'Connected' : 'Disconnected'}</span>
          </li>;
        })}
      </ul>}
      {code && <ShareInvite link={createInviteLink(page, code)} />}
      <button type="button" onClick={() => void connection.leave()}>Leave room</button>
    </div>;
  }

  const busy = snapshot.status === 'creating' || snapshot.status === 'joining' || snapshot.status === 'leaving';
  const invited = invite.status === 'valid';
  return <div className="invite-controls">
    {invited && <p>Invitation to room {invite.code}</p>}
    {!invited && <label>
      Crew size{' '}
      <select value={crewSize} disabled={busy} onChange={(event) => {
        const selected = Number(event.currentTarget.value);
        if (selected === 2 || selected === 3 || selected === 4) setCrewSize(selected);
      }}>
        <option value={2}>2</option>
        <option value={3}>3</option>
        <option value={4}>4</option>
      </select>
    </label>}
    <button type="button" disabled={busy} onClick={() => void (invited
      ? connection.joinByCode(invite.code)
      : connection.create(crewSize))}>
      {invited ? 'Join room' : 'Create room'}
    </button>
    {busy && <p role="status">{snapshot.status === 'leaving' ? 'Leaving room…' : 'Connecting…'}</p>}
    {snapshot.status === 'error' && <p role="alert">{snapshot.error}</p>}
    {invited && <a href="/">Return to Reactor Rescue</a>}
  </div>;
}
