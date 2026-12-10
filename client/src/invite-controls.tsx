import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { DEFAULT_CREW_SIZE, type CrewSize, type LobbyIntent } from '../../shared/src/multiplayer.ts';
import { normalizeRoomCode } from '../../shared/src/room-code.ts';
import { connectionProblem } from './connection-errors.ts';
import { ConnectionStatus } from './connection-status.tsx';
import { createInviteLink, readInviteLink } from './invite-link.ts';
import { LobbyControls } from './lobby-controls.tsx';
import { ReactorActionControls } from './reactor-action-controls.tsx';
import { ReactorDashboard, ReactorTelemetry } from './reactor-dashboard.tsx';
import { createRoomConnection, useRoomConnection } from './room-connection.ts';
import { DisplayNameForm, ShareInvite } from './room-identity.tsx';
import { RoomAnnouncements } from './room-announcements.tsx';
import { RoundResults } from './round-results.tsx';

function isPending(status: ReturnType<typeof useRoomConnection>['status']) {
  return status === 'creating' || status === 'joining' || status === 'restoring' || status === 'reconnecting' || status === 'leaving';
}

export function InviteControls({ page }: { page: URL }) {
  const [returnedToEntry, setReturnedToEntry] = useState(false);
  const invite = readInviteLink(returnedToEntry ? new URL('/', page) : page);
  const [connection] = useState(() => createRoomConnection());
  const [crewSize, setCrewSize] = useState<CrewSize>(DEFAULT_CREW_SIZE);
  const [roomCodeInput, setRoomCodeInput] = useState('');
  const [invalidCode, setInvalidCode] = useState(false);
  const nextLobbyRequest = useRef(0);
  const snapshot = useRoomConnection(connection);
  const room = snapshot.status === 'connected' ? snapshot.state : undefined;
  const screen = snapshot.status === 'connected' ? room?.phase ?? 'lobby'
    : snapshot.status === 'leaving' || snapshot.status === 'reconnecting' || snapshot.status === 'unavailable'
      ? snapshot.status : 'entry';
  const previousScreen = useRef(screen);
  const focusId = screen === 'active' ? 'reactor-dashboard-title' : screen === 'ended' ? 'mission-results-title'
    : screen === 'lobby' ? 'crew-lobby-title' : screen === 'reconnecting' || screen === 'unavailable' ? 'recovery-exit'
      : invite.status === 'valid' ? 'join-room-title' : 'create-room-title';
  const restored = snapshot.status === 'connected' && snapshot.restored;

  useLayoutEffect(() => {
    void connection.restore();
    const onPageHide = (event: PageTransitionEvent) => { if (!event.persisted) connection.pageExit(); };
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, [connection]);

  useLayoutEffect(() => {
    const from = previousScreen.current;
    if (from === screen) return;
    previousScreen.current = screen;
    if (screen !== 'leaving') {
      window.scrollTo(0, 0);
      const restoredControl = restored && (from === 'entry' || from === 'reconnecting') && document.querySelector<HTMLElement>(
        ':is(.dashboard-actions, .lobby-preparation, .results-replay) button:not([aria-disabled="true"]):not(:disabled)',
      );
      (restoredControl || document.getElementById(focusId))?.focus();
    }
  }, [screen, focusId, restored]);

  function sendLobbyIntent(intent: LobbyIntent) {
    const requestId = `lobby-${++nextLobbyRequest.current}`;
    if (connection.sendAction({ scope: 'lobby', requestId, intent })) {
      return requestId;
    }
  }

  function renderScreen() {
    if (snapshot.status === 'reconnecting' || snapshot.status === 'unavailable') {
      const staleRoom = snapshot.status === 'reconnecting' ? snapshot.lastState : undefined;
      return <div className={staleRoom?.phase === 'active' ? 'active-dashboard recovery-screen' : 'invite-controls recovery-screen'}>
        <button id="recovery-exit" type="button" onClick={() => {
          setReturnedToEntry(true);
          void connection.leave();
        }}>{snapshot.status === 'reconnecting' ? 'Stop reconnecting and return to room entry' : 'Return to room entry'}</button>
        {staleRoom?.phase === 'active' && <ReactorTelemetry room={staleRoom} stale />}
      </div>;
    }

    if (invite.status === 'invalid' && !isPending(snapshot.status) && snapshot.status !== 'connected') {
      return <div className="invite-controls room-entry room-entry--invite">
        {snapshot.status === 'error' && <p className="room-entry-feedback" role="alert">{snapshot.error}</p>}
        <p className="room-entry-feedback" role="alert">{connectionProblem('invalid-room-code').error}</p>
        <a href="/">Return to Reactor Rescue</a>
      </div>;
    }

    if (snapshot.status === 'connected') {
      const state = snapshot.state;
      const code = state?.roomCode;
      if (state?.phase === 'active') {
        return <div className="active-dashboard">
          <ReactorDashboard room={state} localSeatId={snapshot.seatId}>
            <ReactorActionControls key={`${state.roundId}:${snapshot.actionGeneration}`} snapshot={snapshot} connection={connection} />
          </ReactorDashboard>
          {!snapshot.seatId && <p role="status">Connected. Waiting to confirm your seat.</p>}
          {snapshot.error && <p role="alert">{snapshot.error}</p>}
          <footer className="dashboard-footer">
            {code && <ShareInvite key={code} code={code} />}
            <button type="button" onClick={() => void connection.leave()}>Leave room</button>
          </footer>
        </div>;
      }
      if (state?.phase === 'ended') {
        return <RoundResults key={state.roundId} snapshot={snapshot} connection={connection} onReplay={sendLobbyIntent} />;
      }
      const localSeat = snapshot.seatId ? state?.crew[snapshot.seatId] : undefined;
      const acknowledgement = snapshot.lastActionAcknowledgement;
      return <div className="invite-controls connected-lobby">
        <section className="lobby-room-tools" aria-labelledby="crew-lobby-title">
          <h2 id="crew-lobby-title" tabIndex={-1}>Crew lobby</h2>
          <p className="crew-local-identity" role="status">
            {localSeat ? <>You are <strong>{localSeat.displayName}</strong></> : 'Connected. Waiting to confirm your seat.'}
          </p>
          {snapshot.error && <p role="alert">{snapshot.error}</p>}
          {code ? <ShareInvite key={code} code={code} link={state?.phase === 'lobby' ? createInviteLink(page, code) : undefined} />
            : <p role="status">Waiting for the room code.</p>}
          {localSeat && state?.phase === 'lobby' && <DisplayNameForm key={snapshot.seatId} displayName={localSeat.displayName}
            acknowledgement={acknowledgement} onSave={(displayName) => sendLobbyIntent({ kind: 'set-display-name', displayName })} />}
        </section>
        {state?.phase === 'lobby' && <LobbyControls room={state} localSeatId={snapshot.seatId}
          connection={connection} onAction={sendLobbyIntent} />}
        <button type="button" onClick={() => void connection.leave()}>Leave room</button>
      </div>;
    }

    const busy = isPending(snapshot.status);
    const invited = invite.status === 'valid';
    const pendingMessage = snapshot.status === 'creating' ? 'Creating room…'
      : snapshot.status === 'joining' ? 'Joining room…'
        : 'Leaving room…';

    function createRoom(event: FormEvent<HTMLFormElement>) {
      event.preventDefault();
      if (isPending(connection.getSnapshot().status)) return;
      setInvalidCode(false);
      void connection.create(crewSize);
    }

    function joinRoom(event: FormEvent<HTMLFormElement>) {
      event.preventDefault();
      if (isPending(connection.getSnapshot().status)) return;
      const code = invited ? invite.code : normalizeRoomCode(roomCodeInput);
      setInvalidCode(!code);
      if (code) void connection.joinByCode(code);
    }

    return <div className={`invite-controls room-entry${invited ? ' room-entry--invite' : ''}`}>
      {!invited && <form className="room-entry-card" aria-labelledby="create-room-title" aria-busy={busy} onSubmit={createRoom}>
        <h2 id="create-room-title" tabIndex={-1}>Create room</h2>
        <label htmlFor="crew-size">Crew size</label>
        <select id="crew-size" value={crewSize} aria-disabled={busy || undefined} onChange={(event) => {
          if (busy) return;
          const selected = Number(event.currentTarget.value);
          if (selected === 2 || selected === 3 || selected === 4) setCrewSize(selected);
        }}>
          <option value={2}>2 seats</option>
          <option value={3}>3 seats</option>
          <option value={4}>4 seats</option>
        </select>
        <button type="submit" aria-disabled={busy || undefined}>Create room</button>
      </form>}
      <form className="room-entry-card" aria-labelledby="join-room-title" aria-busy={busy} onSubmit={joinRoom}>
        <h2 id="join-room-title" tabIndex={-1}>{invited ? 'Join invited room' : 'Join room'}</h2>
        {invited ? <p>Room code <strong className="room-entry-code">{invite.code}</strong></p> : <>
          <label htmlFor="room-code">Room code</label>
          <input id="room-code" className="room-entry-code" name="roomCode" type="text"
            value={roomCodeInput} readOnly={busy} autoComplete="off" autoCapitalize="characters" spellCheck={false}
            aria-invalid={invalidCode || undefined} aria-describedby={invalidCode ? 'room-code-error' : undefined}
            placeholder="ABC234" required onChange={(event) => {
              setRoomCodeInput(event.currentTarget.value);
              setInvalidCode(false);
            }} />
        </>}
        <button className={invited ? undefined : 'room-entry-secondary'} type="submit" aria-disabled={busy || undefined}>Join room</button>
      </form>
      {busy && snapshot.status !== 'restoring' && <p className="room-entry-feedback" role="status">{pendingMessage}</p>}
      {invalidCode ? <p className="room-entry-feedback" id="room-code-error" role="alert">
        Enter the six-character room code from your host.
      </p> : snapshot.status === 'error' && <p className="room-entry-feedback" role="alert">{snapshot.error}</p>}
      {invited && <a href="/">Return to Reactor Rescue</a>}
    </div>;
  }

  return <>
    <ConnectionStatus snapshot={snapshot} />
    {renderScreen()}
    <RoomAnnouncements room={snapshot.status === 'reconnecting' ? snapshot.lastState : room}
      localSeatId={snapshot.status === 'connected' || snapshot.status === 'reconnecting' ? snapshot.seatId : undefined} />
  </>;
}
