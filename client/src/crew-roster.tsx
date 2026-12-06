import type { PlayerRole } from '../../shared/src/multiplayer.ts';
import { FocusableButton } from './focusable-button.tsx';
import type { RoomSnapshot } from './room-connection.ts';

export const roleLabels: Record<PlayerRole, string> = {
  engineer: 'Engineer', operator: 'Operator', technician: 'Technician', commander: 'Commander',
};

type CrewRosterProps = {
  room: Pick<RoomSnapshot, 'crew' | 'orderedSeatIds' | 'crewSize' | 'hostSeatId' | 'phase'>;
  localSeatId?: string;
  onRemoveBot?: (seatId: string) => void;
  botControlsDisabled?: boolean;
};

export function CrewRoster({ room, localSeatId, onRemoveBot, botControlsDisabled }: CrewRosterProps) {
  const { crew, crewSize, hostSeatId, orderedSeatIds, phase } = room;
  const seats = orderedSeatIds.flatMap((id) => {
    const seat = crew[id];
    return seat ? [{ id, seat }] : [];
  });
  const vacantSeats = Math.max(0, crewSize - seats.length);

  return <section className="crew-panel" aria-labelledby="crew-roster-title">
    <header className="crew-panel-heading">
      <h2 id="crew-roster-title">Crew roster</h2>
      <p role="status">{seats.length} of {crewSize} seats occupied</p>
    </header>
    <ul className="crew-roster" role="list">
      {seats.map(({ id, seat }) => {
        const isLocal = id === localSeatId;
        return <li key={id} className={isLocal ? 'crew-seat crew-roster-local' : 'crew-seat'}>
          <div className="crew-seat-identity">
            <div className="crew-seat-name">
              <strong>{seat.displayName}</strong>
              {isLocal && <span className="crew-seat-tag crew-seat-marker">You</span>}
              {id === hostSeatId && <span className="crew-seat-tag crew-seat-marker">Host</span>}
            </div>
            <p className="crew-seat-role">{seat.role ? roleLabels[seat.role] : 'No role selected'}</p>
          </div>
          <div className="crew-seat-status">
            <span className="crew-seat-tag">{seat.isBot ? 'Bot' : 'Human'}</span>
            <span className="crew-seat-tag">{seat.isBot ? 'Server-controlled' : seat.connected ? 'Connected' : 'Disconnected'}</span>
            <span className="crew-seat-tag">{seat.ready ? 'Ready' : 'Not ready'}</span>
            {seat.isBot && onRemoveBot && <FocusableButton type="button" aria-label={`Remove ${seat.displayName}`} disabled={botControlsDisabled}
              onClick={() => onRemoveBot(id)}>Remove</FocusableButton>}
          </div>
        </li>;
      })}
      {Array.from({ length: vacantSeats }, (_, index) =>
        <li key={`vacancy-${index}`} className="crew-seat-vacant">
          {phase === 'lobby' ? 'Available seat' : 'Vacant seat'}
        </li>)}
    </ul>
  </section>;
}
