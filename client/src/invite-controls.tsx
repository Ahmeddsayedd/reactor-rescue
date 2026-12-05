import { useRef, useState } from 'react';
import { DEFAULT_CREW_SIZE, PLAYER_ROLES, type CrewSize, type LobbyIntent, type PlayerRole } from '../../shared/src/multiplayer.ts';
import { connectionProblem } from './connection-errors.ts';
import { createInviteLink, readInviteLink } from './invite-link.ts';
import { createRoomConnection, useRoomConnection } from './room-connection.ts';

const roleLabels: Record<PlayerRole, string> = {
  engineer: 'Engineer', operator: 'Operator', technician: 'Technician', commander: 'Commander',
};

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
  const nextLobbyRequest = useRef(0);
  const [lobbyRequestId, setLobbyRequestId] = useState<string>();
  const snapshot = useRoomConnection(connection);

  function sendLobbyIntent(intent: LobbyIntent) {
    const requestId = `lobby-${++nextLobbyRequest.current}`;
    if (connection.sendAction({ scope: 'lobby', requestId, intent })) {
      setLobbyRequestId(requestId);
    }
  }

  if (invite.status === 'invalid') {
    return <div className="invite-controls">
      <p role="alert">{connectionProblem('invalid-room-code').error}</p>
      <a href="/">Return to Reactor Rescue</a>
    </div>;
  }

  if (snapshot.status === 'connected') {
    const state = snapshot.state;
    const code = state?.roomCode;
    const endedRoundId = state?.phase === 'ended' ? state.roundId : undefined;
    const acknowledgement = snapshot.lastActionAcknowledgement;
    const rejection = acknowledgement?.result === 'rejected' && acknowledgement.requestId === lobbyRequestId
      ? acknowledgement.code : undefined;
    const hostBlock = !snapshot.seatId ? 'Waiting to confirm your seat.'
      : snapshot.seatId !== state?.hostSeatId ? 'Only the host can start the round.' : undefined;
    return <div className="invite-controls">
      <p role="status">{code ? `Joined room ${code}.` : 'Connected. Waiting for room code.'}</p>
      {snapshot.error && <p role="alert">{snapshot.error}</p>}
      {state && state.orderedSeatIds.length > 0 && <ul className="crew-roster" aria-label="Crew roster">
        {state.orderedSeatIds.map((seatId) => {
          const seat = state.crew[seatId];
          return seat && <li key={seatId}>
            <span>{seat.displayName}{seatId === state.hostSeatId && ' · Host'}{seat.role && ` · ${roleLabels[seat.role]}`}</span>
            <span>{seat.isBot ? 'Bot · Ready' : seat.connected ? `Connected · ${seat.ready ? 'Ready' : 'Not ready'}` : 'Disconnected'}</span>
            {seat.isBot && state.phase === 'lobby' && !hostBlock && <button type="button"
              aria-label={`Remove ${seat.displayName}`}
              onClick={() => sendLobbyIntent({ kind: 'remove-bot', botSeatId: seatId })}>Remove</button>}
          </li>;
        })}
      </ul>}
      {state?.phase === 'lobby' && state.orderedSeatIds.length > 0 && <>
        {!hostBlock && <button type="button" disabled={state.orderedSeatIds.length >= state.crewSize}
          onClick={() => sendLobbyIntent({ kind: 'add-bot' })}>Add bot</button>}
        <div className="lobby-options" role="group" aria-label="Choose a specialty">
          {PLAYER_ROLES.map((role) => <button key={role} type="button"
            disabled={Object.values(state.crew).some((seat) => seat.role === role)}
            onClick={() => sendLobbyIntent({ kind: 'select-role', role })}>{roleLabels[role]}</button>)}
        </div>
        <div className="lobby-options" role="group" aria-label="Your readiness">
          <button type="button" onClick={() => sendLobbyIntent({ kind: 'set-ready', ready: true })}>Mark ready</button>
          <button type="button" onClick={() => sendLobbyIntent({ kind: 'set-ready', ready: false })}>Mark not ready</button>
        </div>
        <p id="launch-status" role="status">
          {state.lobbyReady ? 'All human players are ready.' : 'Waiting for all human players to choose a specialty and mark ready.'}
          {hostBlock && ` ${hostBlock}`}
        </p>
        <button type="button" aria-describedby="launch-status" disabled={!!hostBlock || !state.lobbyReady}
          onClick={() => sendLobbyIntent({ kind: 'launch-round' })}>Start Round</button>
      </>}
      {state?.phase === 'active' && <p>
        Round in progress. The lobby is closed to new players. Time remaining:{' '}
        {state.durationTicks - state.elapsedTicks} seconds
      </p>}
      {state?.phase === 'ended' && <>
        <p role="status">Round ended.</p>
        {!hostBlock && endedRoundId && <button type="button"
          onClick={() => sendLobbyIntent({ kind: 'replay', roundId: endedRoundId })}>Return to lobby</button>}
      </>}
      {rejection && <p role="alert">{rejection === 'role-unavailable'
        ? 'That specialty was taken. Choose another.'
        : rejection === 'role-required'
          ? 'Choose a specialty before marking yourself ready.'
          : rejection === 'host-required' ? 'Only the host can make that change.'
            : rejection === 'room-full' ? 'All crew seats are occupied or reserved.'
            : rejection === 'lobby-not-ready' ? 'Every human player must choose a specialty and mark ready.'
              : 'Could not update your lobby settings. Try again in the lobby.'}</p>}
      {code && state?.phase === 'lobby' && <ShareInvite link={createInviteLink(page, code)} />}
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
