import { useEffect, useRef, useState } from 'react';
import { PLAYER_ROLES, type ActionRejectionCode, type LobbyIntent, type PlayerRole } from '../../shared/src/multiplayer.ts';
import { CrewRoster, roleLabels } from './crew-roster.tsx';
import { FocusableButton } from './focusable-button.tsx';
import type { createRoomConnection, RoomSnapshot } from './room-connection.ts';

const specialties: Record<PlayerRole, string> = {
  engineer: 'Cooling lowers reactor temperature by 12.',
  operator: 'Power routing restores 20 energy.',
  technician: 'System repair restores 14 integrity.',
  commander: 'Crewmates have up to 10 ticks to confirm your coordinated repair requests and 9 to confirm emergency shutdown requests.',
};

const rejectionMessages: Partial<Record<ActionRejectionCode, string>> = {
  'rate-limited': 'Too many actions. Wait a moment and try again.',
  'role-unavailable': 'That specialty was taken. Choose another.',
  'role-required': 'Choose a specialty before marking yourself ready.',
  'host-required': 'Only the current host can make that change.',
  'room-full': 'All crew seats are occupied or reserved.',
  'bot-not-found': 'That bot is no longer in the crew.',
  'lobby-not-ready': 'Every human player must choose a specialty and mark ready.',
  'wrong-phase': 'The lobby is no longer open for that action.',
};

type LobbyControlsProps = {
  room: RoomSnapshot;
  localSeatId?: string;
  connection: ReturnType<typeof createRoomConnection>;
  onAction: (intent: LobbyIntent) => string | undefined;
};

export function LobbyControls({ room, localSeatId, connection, onAction }: LobbyControlsProps) {
  const pendingRequest = useRef<{ id: string; kind: LobbyIntent['kind'] }>(undefined);
  const [pendingKind, setPendingKind] = useState<LobbyIntent['kind']>();
  const [error, setError] = useState('');
  const removedBot = useRef<string>(undefined);
  const botControls = useRef<HTMLDivElement>(null);
  const localSeat = localSeatId ? room.crew[localSeatId] : undefined;
  const canAct = !!localSeat?.connected && !localSeat.isBot;
  const isHost = canAct && localSeatId === room.hostSeatId;
  const humans = Object.values(room.crew).filter((seat) => !seat.isBot);
  const readyHumans = humans.filter((seat) => seat.connected && seat.role && seat.ready).length;
  const locked = !canAct || !!pendingKind;
  const waiting = !canAct ? 'Waiting to confirm your seat.'
    : room.lobbyReady ? 'All human players are ready.'
      : humans.some((seat) => !seat.connected) ? 'Waiting for all human players to connect.'
        : humans.some((seat) => !seat.role) ? 'Each human player must choose a specialty.'
          : 'Waiting for all human players to mark ready.';

  useEffect(() => connection.subscribe(() => {
    const snapshot = connection.getSnapshot();
    const pending = pendingRequest.current;
    if (snapshot.status !== 'connected' || !pending) return;
    const ack = snapshot.lastActionAcknowledgement;
    if (ack?.scope !== 'lobby' || ack.requestId !== pending.id) return;
    // Keep an accepted launch locked until the synchronized phase leaves the lobby.
    if (ack.result === 'accepted' && pending.kind === 'launch-round') return;
    pendingRequest.current = undefined;
    setPendingKind(undefined);
    if (ack.result === 'rejected') {
      removedBot.current = undefined;
      setError(rejectionMessages[ack.code] ?? 'Could not update the lobby. Try again.');
    }
  }), [connection]);

  useEffect(() => {
    if (!removedBot.current || room.crew[removedBot.current]) return;
    removedBot.current = undefined;
    if (document.activeElement === document.body) botControls.current?.querySelector('button')?.focus();
  }, [room.crew]);

  function submit(intent: LobbyIntent) {
    if (!canAct || pendingRequest.current) return;
    const requestId = onAction(intent);
    if (!requestId) {
      setError('Could not send the request. Check your connection and try again.');
      return;
    }
    pendingRequest.current = { id: requestId, kind: intent.kind };
    if (intent.kind === 'remove-bot') removedBot.current = intent.botSeatId;
    setPendingKind(intent.kind);
    setError('');
  }

  return <>
    <CrewRoster room={room} localSeatId={localSeatId} botControlsDisabled={locked}
      onRemoveBot={isHost ? (botSeatId) => submit({ kind: 'remove-bot', botSeatId }) : undefined} />
    <div className="lobby-preparation">
      {pendingKind && <p role="status">{pendingKind === 'launch-round' ? 'Starting round…' : 'Updating lobby…'}</p>}
      {error && <p className="lobby-control-error" role="alert">{error}</p>}
      <section className="lobby-control-panel" aria-labelledby="specialty-title">
        <h2 id="specialty-title">Choose a specialty</h2>
        <div className="lobby-role-grid">
          {PLAYER_ROLES.map((role) => {
            const selected = localSeat?.role === role;
            const occupiedBy = Object.entries(room.crew).find(([id, seat]) => id !== localSeatId && seat.role === role)?.[1];
            return <FocusableButton key={role} type="button" className="lobby-role-choice"
              aria-labelledby={`specialty-${role}`} aria-describedby={`bonus-${role} availability-${role}`}
              aria-pressed={selected} disabled={locked || selected || !!occupiedBy}
              onClick={() => submit({ kind: 'select-role', role })}>
              <strong id={`specialty-${role}`}>{roleLabels[role]}</strong>
              <span className="lobby-role-bonus" id={`bonus-${role}`}>{specialties[role]}</span>
              <span className="lobby-role-availability" id={`availability-${role}`}>
                {selected ? 'Your specialty' : occupiedBy ? `Taken by ${occupiedBy.displayName}` : 'Available'}
              </span>
            </FocusableButton>;
          })}
        </div>
      </section>
      <section className="lobby-control-panel" aria-labelledby="ready-title">
        <h2 id="ready-title">Your readiness</h2>
        {canAct && !localSeat.role && <p id="ready-requirement">Choose a specialty before marking ready.</p>}
        <div className="lobby-control-actions">
          <FocusableButton type="button" aria-pressed={!!localSeat?.ready} disabled={locked || !localSeat?.role || localSeat.ready}
            aria-describedby={canAct && !localSeat.role ? 'ready-requirement' : undefined}
            onClick={() => submit({ kind: 'set-ready', ready: true })}>Ready</FocusableButton>
          <FocusableButton type="button" aria-pressed={canAct && !localSeat.ready} disabled={locked || !localSeat?.ready}
            onClick={() => submit({ kind: 'set-ready', ready: false })}>Not ready</FocusableButton>
        </div>
      </section>
      <section className="lobby-control-panel" aria-labelledby="launch-title">
        <h2 id="launch-title">Launch</h2>
        <p id="launch-status" role="status">
          <strong>{readyHumans} of {humans.length} human players ready.</strong> {waiting}
        </p>
        {!isHost && canAct && <p>Only the host can add or remove bots and start the round.</p>}
        {isHost && <div className="lobby-control-actions" ref={botControls}>
          <FocusableButton type="button" className="lobby-secondary" disabled={locked || room.orderedSeatIds.length >= room.crewSize}
            onClick={() => submit({ kind: 'add-bot' })}>Add bot</FocusableButton>
          <FocusableButton type="button" aria-describedby="launch-status" disabled={locked || !room.lobbyReady}
            onClick={() => submit({ kind: 'launch-round' })}>{pendingKind === 'launch-round' ? 'Starting round…' : 'Start round'}</FocusableButton>
        </div>}
      </section>
    </div>
  </>;
}
