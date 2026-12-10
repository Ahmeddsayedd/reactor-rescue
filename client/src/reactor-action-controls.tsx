import { useId, useRef, useState } from 'react';
import type { RoundIntent } from '../../shared/src/multiplayer.ts';
import { SHUTDOWN_MINIMUM_TEMPERATURE } from '../../shared/src/reactor-actions.ts';
import { roleLabels } from './crew-roster.tsx';
import { FocusableButton } from './focusable-button.tsx';
import { MissionFeed, MISSION_FEED_LIMIT, type ActionFeedback } from './mission-feed.tsx';
import type { createRoomConnection, useRoomConnection } from './room-connection.ts';
import { actionLabels, getRoundActions, prepareRoundSubmission, rejectionMessage, roundActionReply, submissionStatus, type RoundSubmission } from './round-actions.ts';

type ConnectedSnapshot = Extract<ReturnType<typeof useRoomConnection>, { status: 'connected' }>;
type ActionCard = ReturnType<typeof getRoundActions>['basic'][number];

const actionAppearance = {
  cool: ['cooling', 'M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9'],
  'route-power': ['power', 'M13 2 5 13h6l-1 9 9-12h-6l1-8Z'],
  repair: ['repair', 'M9 4h6v5h5v6h-5v5H9v-5H4V9h5Z'],
  'request-coordinated-repair': ['cooperation', 'M4 12h16M12 4v16M4 8V4h4m8 0h4v4m0 8v4h-4m-8 0H4v-4'],
  'confirm-coordinated-repair': ['cooperation', 'm4 12 5 5L20 6'],
  'arm-emergency-shutdown': ['emergency', 'M12 3 2 21h20L12 3Zm0 6v5m0 3v1'],
  'confirm-emergency-shutdown': ['emergency', 'M12 3v9m-4-7a8 8 0 1 0 8 0'],
} satisfies Record<RoundIntent['kind'], [string, string]>;

function ActionControl({ action, locked, pending, criticalHeat, onAction }: {
  action: ActionCard;
  locked: boolean;
  pending: boolean;
  criticalHeat: boolean;
  onAction: (intent: RoundIntent) => void;
}) {
  const descriptionId = useId();
  const { intent, label, cost, effect, cooldown, cooldownStatus, specialized, unavailable } = action;
  const [system, icon] = actionAppearance[action.kind];
  const disabled = locked || !!unavailable || !intent;
  const state = pending ? 'pending' : cooldownStatus ? 'cooldown' : disabled ? 'disabled'
    : system === 'emergency' && criticalHeat ? 'critical' : 'available';
  return <div className="dashboard-action" data-system={system} data-state={state} data-specialized={specialized || undefined}>
    <FocusableButton type="button" aria-describedby={descriptionId} disabled={disabled}
      onClick={() => intent && onAction(intent)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icon} /></svg>
      {label}
    </FocusableButton>
    <div id={descriptionId}>
      {specialized && <strong className="dashboard-specialty">Your specialty bonus</strong>}
      <p>{effect}</p>
      <p>{cost} energy · {typeof cooldown === 'number' ? `${cooldown}-tick cooldown` : cooldown}</p>
      {cooldownStatus && cooldownStatus !== unavailable && <p>{cooldownStatus}</p>}
      <p className="dashboard-action-availability">{pending ? 'Pending server response' : unavailable
        ?? (locked ? 'Waiting for server' : state === 'critical' ? 'Available at critical heat' : 'Available')}</p>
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
    if (latest.status !== 'connected' || latest.actionGeneration !== snapshot.actionGeneration) return;
    if (current.current && submissionStatus(latest, current.current)?.pending) return;
    // The server retains this seat's request history across a page reload.
    const requestId = `player-action-${crypto.getRandomValues(new Uint32Array(4)).join('-')}`;
    const submission = prepareRoundSubmission(latest, room?.roundId, requestId, intent);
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
    <ActionControl key={action.kind} action={action} locked={!!status?.pending || !!sendError}
      pending={!!status?.pending && submitted?.request.intent.kind === action.kind}
      criticalHeat={room.temperature >= SHUTDOWN_MINIMUM_TEMPERATURE} onAction={submit} />);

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
      <section className="dashboard-card" aria-labelledby="repair-controls-title" data-request-open={!!room.coordinatedRepairRequest}>
        <h3 id="repair-controls-title">Coordinated repair</h3>
        <p>Required to win. One crew seat requests the repair and a different seat assists before the window closes.</p>
        {room.coordinatedRepairRequest && <CooperationPrompt request={room.coordinatedRepairRequest} room={room} localSeatId={seatId} />}
        <div className="dashboard-action-grid">{controls(actions.repair)}</div>
      </section>
      <section className="dashboard-card" aria-labelledby="shutdown-controls-title" data-request-open={!!room.emergencyShutdownRequest}>
        <h3 id="shutdown-controls-title">Emergency shutdown</h3>
        <p>One use per round. A different crew seat must confirm while the reactor is at critical heat.</p>
        {room.emergencyShutdownRequest && <CooperationPrompt request={room.emergencyShutdownRequest} room={room} localSeatId={seatId} />}
        <div className="dashboard-action-grid">{controls(actions.shutdown)}</div>
      </section>
    </div>
    <MissionFeed room={room} actions={history} />
  </section>;
}
