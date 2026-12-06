import { useId, useRef, useState } from 'react';
import type { RoundIntent } from '../../shared/src/multiplayer.ts';
import { roleLabels } from './crew-roster.tsx';
import { MissionFeed, MISSION_FEED_LIMIT, type ActionFeedback } from './mission-feed.tsx';
import type { createRoomConnection, useRoomConnection } from './room-connection.ts';
import { actionLabels, getRoundActions, prepareRoundSubmission, rejectionMessage, roundActionReply, submissionStatus, type RoundSubmission } from './round-actions.ts';

type ConnectedSnapshot = Extract<ReturnType<typeof useRoomConnection>, { status: 'connected' }>;
type ActionCard = ReturnType<typeof getRoundActions>['basic'][number];

function ActionControl({ action, locked, onAction }: {
  action: ActionCard;
  locked: boolean;
  onAction: (intent: RoundIntent) => void;
}) {
  const descriptionId = useId();
  const { intent, label, cost, effect, cooldown, cooldownStatus, specialized, unavailable } = action;
  return <div className="dashboard-action" data-specialized={specialized || undefined}>
    {specialized && <strong className="dashboard-specialty">Your specialty bonus</strong>}
    <button type="button" aria-describedby={descriptionId} disabled={locked || !!unavailable || !intent}
      onClick={() => intent && onAction(intent)}>{label}</button>
    <div id={descriptionId}>
      <p>{effect}</p>
      <p>{cost} energy · {typeof cooldown === 'number' ? `${cooldown}-tick cooldown` : cooldown}</p>
      {cooldownStatus && cooldownStatus !== unavailable && <p>{cooldownStatus}</p>}
      <p className="dashboard-action-availability">{unavailable ?? (locked ? 'Waiting for server' : 'Available')}</p>
    </div>
  </div>;
}

function CooperationPrompt({ request, room, localSeatId }: {
  request: NonNullable<NonNullable<ConnectedSnapshot['state']>['coordinatedRepairRequest']>;
  room: NonNullable<ConnectedSnapshot['state']>;
  localSeatId?: string;
}) {
  const remaining = request.lastEligibleTick - room.elapsedTicks;
  const requester = room.crew[request.requestingSeatId]?.displayName;
  return <p className="dashboard-cooperation-prompt">
    {request.requestingSeatId === localSeatId ? 'You opened this request.' : `Opened by ${requester ?? 'a departed crew member'}.`}{' '}
    {remaining < 0 ? 'Confirmation expired.' : remaining === 0 ? 'Last eligible tick for confirmation.'
      : `${remaining} ${remaining === 1 ? 'tick' : 'ticks'} until the inclusive confirmation deadline.`}
  </p>;
}

export function ReactorActionControls({ snapshot, connection }: {
  snapshot: ConnectedSnapshot;
  connection: Pick<ReturnType<typeof createRoomConnection>, 'getSnapshot' | 'sendAction'>;
}) {
  const nextId = useRef(0);
  const current = useRef<RoundSubmission>(undefined);
  const [submitted, setSubmitted] = useState<RoundSubmission>();
  const [sendError, setSendError] = useState('');
  const [history, setHistory] = useState<ActionFeedback[]>([]);
  const { state: room, seatId } = snapshot;
  if (!room || room.phase !== 'active') return null;

  const actions = getRoundActions(room, seatId, !snapshot.error);
  const role = seatId ? room.crew[seatId]?.role : undefined;
  const status = submitted && submissionStatus(snapshot, submitted);
  const reply = submitted && roundActionReply(snapshot, submitted);
  const result = reply?.result === 'rejected' ? `Rejected. ${rejectionMessage(reply.code)}` : 'Accepted by server.';
  const feedback = submitted && reply ? `${actionLabels[submitted.request.intent.kind]} · ${result}` : '';
  if (reply && !history.some((entry) => entry.roundId === reply.roundId && entry.requestId === reply.requestId)) {
    // Capture the first snapshot that contains this private acknowledgement.
    setHistory([...history, {
      roundId: reply.roundId, requestId: reply.requestId, receivedAtTick: room.elapsedTicks,
      result: reply.result, message: feedback,
    }].slice(-MISSION_FEED_LIMIT));
  }

  function submit(intent: RoundIntent) {
    const latest = connection.getSnapshot();
    if (current.current && submissionStatus(latest, current.current)?.pending) return;
    const submission = prepareRoundSubmission(latest, room?.roundId, `player-action-${++nextId.current}`, intent);
    if (!submission) return;
    current.current = submission;
    if (!connection.sendAction(submission.request)) {
      current.current = undefined;
      setSendError('Connection unavailable. Action was not sent.');
      return;
    }
    setSendError('');
    setSubmitted(submission);
  }

  const controls = (group: ActionCard[]) => group.map((action) =>
    <ActionControl key={action.kind} action={action} locked={!!status?.pending || !!sendError} onAction={submit} />);

  return <section className="dashboard-actions" aria-labelledby="reactor-actions-title">
    <header>
      <h2 id="reactor-actions-title">Reactor controls</h2>
      {role && <p className="dashboard-muted">{roleLabels[role]} specialty · Every specialty can use all actions.</p>}
    </header>
    <p className="dashboard-action-feedback" role="status" aria-atomic="true">
      {sendError || feedback}
    </p>
    <div className="dashboard-action-grid">{controls(actions.basic)}</div>
    <div className="dashboard-cooperation">
      <section className="dashboard-card" aria-labelledby="repair-controls-title">
        <h3 id="repair-controls-title">Coordinated repair</h3>
        <p>Required to win. One crew seat requests the repair and a different seat assists before the window closes.</p>
        {room.coordinatedRepairRequest && <CooperationPrompt request={room.coordinatedRepairRequest} room={room} localSeatId={seatId} />}
        <div className="dashboard-action-grid">{controls(actions.repair)}</div>
      </section>
      <section className="dashboard-card" aria-labelledby="shutdown-controls-title">
        <h3 id="shutdown-controls-title">Emergency shutdown</h3>
        <p>One use per round. A different crew seat must confirm while the reactor is at critical heat.</p>
        {room.emergencyShutdownRequest && <CooperationPrompt request={room.emergencyShutdownRequest} room={room} localSeatId={seatId} />}
        <div className="dashboard-action-grid">{controls(actions.shutdown)}</div>
      </section>
    </div>
    <MissionFeed room={room} actions={history} />
  </section>;
}
