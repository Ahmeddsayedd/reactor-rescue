import { useRef, useState } from 'react';
import type { LobbyIntent, RoundOutcome } from '../../shared/src/multiplayer.ts';
import { roleLabels } from './crew-roster.tsx';
import type { createRoomConnection, RoomSnapshot } from './room-connection.ts';
import { ShareInvite } from './room-identity.tsx';
import { formatRoundTime } from './round-time.ts';

type Snapshot = ReturnType<ReturnType<typeof createRoomConnection>['getSnapshot']>;
type ConnectedSnapshot = Extract<Snapshot, { status: 'connected' }>;
type Summary = NonNullable<RoomSnapshot['roundSummary']>;

const reasons: Record<RoundOutcome['reason'], string> = {
  stabilized: 'The crew stabilized the reactor and completed coordinated repair.',
  meltdown: 'Reactor temperature reached the meltdown limit.',
  'system-failure': 'System integrity fell to zero.',
  'unstable-reactor': 'The reactor was outside safe operating limits when time expired.',
  'cooperation-incomplete': 'Time expired before the crew completed mandatory coordinated repair.',
};

const scoreLabels = {
  survival: 'Survival',
  integrity: 'Integrity',
  energy: 'Energy',
  stability: 'Temperature stability',
  cooperation: 'Coordinated repair',
  victory: 'Victory bonus',
} satisfies Record<keyof Summary['scoreBreakdown'], string>;

function currentSummary(room: RoomSnapshot | undefined) {
  if (room?.phase === 'ended' && room.roundId && room.roundSummary?.roundId === room.roundId) return room.roundSummary;
}

function isConnectedHost(snapshot: ConnectedSnapshot) {
  const seat = snapshot.seatId && snapshot.state?.crew[snapshot.seatId];
  return !!seat && seat.connected && !seat.isBot && snapshot.seatId === snapshot.state?.hostSeatId;
}

export function replayIntent(snapshot: Snapshot, displayedRoundId: string | undefined): LobbyIntent | undefined {
  if (snapshot.status !== 'connected' || snapshot.error || !isConnectedHost(snapshot)) return;
  const summary = currentSummary(snapshot.state);
  if (summary && summary.roundId === displayedRoundId) return { kind: 'replay', roundId: summary.roundId };
}

function ResultsDetails({ summary, localSeatId }: { summary: Summary; localSeatId?: string }) {
  const { finalResources, elapsedTicks, cooperationComplete, scoreBreakdown, crew } = summary;
  return <div className="results-details">
    <section className="dashboard-card" aria-labelledby="final-reactor-title">
      <h2 id="final-reactor-title">Final reactor readings</h2>
      <dl className="results-readings">
        <div><dt>Temperature</dt><dd>{finalResources.temperature} / 100</dd></div>
        <div><dt>Energy reserves</dt><dd>{finalResources.energy} / 100</dd></div>
        <div><dt>System integrity</dt><dd>{finalResources.integrity} / 100</dd></div>
        <div><dt>Survival time</dt><dd>{formatRoundTime(elapsedTicks)}</dd></div>
        <div><dt>Mandatory coordinated repair</dt><dd>{cooperationComplete ? 'Completed' : 'Incomplete'}</dd></div>
      </dl>
    </section>
    <section className="dashboard-card" aria-labelledby="score-breakdown-title">
      <h2 id="score-breakdown-title">Score breakdown</h2>
      <dl className="results-breakdown">
        {(Object.keys(scoreLabels) as (keyof typeof scoreLabels)[]).map((component) => <div key={component}>
          <dt>{scoreLabels[component]}</dt><dd>{scoreBreakdown[component]} pts</dd>
        </div>)}
      </dl>
    </section>
    <section className="dashboard-card results-crew" aria-labelledby="mission-crew-title">
      <h2 id="mission-crew-title">Participating crew</h2>
      <ul className="crew-roster" role="list">
        {crew.map((seat) => <li className="crew-seat" key={seat.seatId}>
          <div className="crew-seat-identity">
            <div className="crew-seat-name">
              <strong>{seat.displayName}</strong>
              {seat.seatId === localSeatId && <span className="crew-seat-tag crew-seat-marker">You</span>}
            </div>
            <p className="crew-seat-role">{seat.role ? roleLabels[seat.role] : 'No specialty'}</p>
          </div>
          <span className="crew-seat-tag">{seat.isBot ? 'Bot' : 'Human'}</span>
        </li>)}
      </ul>
    </section>
  </div>;
}

export function RoundResults({ snapshot, connection, onReplay }: {
  snapshot: ConnectedSnapshot;
  connection: Pick<ReturnType<typeof createRoomConnection>, 'getSnapshot' | 'leave'>;
  onReplay: (intent: LobbyIntent) => string | undefined;
}) {
  const request = useRef<string>(undefined);
  const [requestId, setRequestId] = useState<string>();
  const [sendFailed, setSendFailed] = useState(false);
  const summary = currentSummary(snapshot.state);
  const host = isConnectedHost(snapshot);
  const code = snapshot.state?.roomCode;
  const acknowledgement = snapshot.lastActionAcknowledgement;
  const rejection = requestId && acknowledgement?.scope === 'lobby' && acknowledgement.requestId === requestId
    && acknowledgement.result === 'rejected' ? acknowledgement.code : undefined;
  const pending = !!requestId && !rejection;

  function playAgain() {
    const latest = connection.getSnapshot();
    const intent = replayIntent(latest, summary?.roundId);
    if (!intent || latest.status !== 'connected') return;
    const reply = latest.lastActionAcknowledgement;
    if (request.current && !(reply?.scope === 'lobby' && reply.requestId === request.current && reply.result === 'rejected')) return;
    const id = onReplay(intent);
    setSendFailed(!id);
    if (id) {
      request.current = id;
      setRequestId(id);
    }
  }

  return <div className="mission-results" data-outcome={summary?.outcome.result}>
    <header className="results-header">
      <div>
        <h1 id="mission-results-title" tabIndex={-1}>Mission results</h1>
        {summary ? <>
          <p className="results-outcome">{summary.outcome.result === 'victory' ? 'Victory' : 'Defeat'}</p>
          <p>{reasons[summary.outcome.reason]}</p>
        </> : <p role="status">Round ended. Waiting for the final mission summary.</p>}
      </div>
      {summary && <div className="results-score">
        <span>Final team score</span>
        <p><strong>{summary.finalScore}</strong> / 1000</p>
      </div>}
    </header>
    <div className="results-replay">
      {host ? <button className="results-replay-button" type="button" aria-disabled={!summary || pending || !!snapshot.error || undefined}
        onClick={() => { if (!pending) playAgain(); }}>Play Again</button>
        : <p role="status">Waiting for the host to return the crew to the lobby.</p>}
      {host && pending && <p role="status">Returning the crew to the lobby…</p>}
      {rejection && <p role="alert">{rejection === 'host-required'
        ? 'Only the current host can return the crew to the lobby.'
        : 'Replay was rejected. Try again if this round is still complete.'}</p>}
      {sendFailed && <p role="alert">Could not send the replay request. Check your connection and try again.</p>}
      {snapshot.error && <p role="alert">{snapshot.error}</p>}
    </div>
    {summary && <ResultsDetails summary={summary} localSeatId={snapshot.seatId} />}
    <footer className="dashboard-footer">
      {code && <ShareInvite code={code} />}
      <button type="button" onClick={() => void connection.leave()}>Leave room</button>
    </footer>
  </div>;
}
