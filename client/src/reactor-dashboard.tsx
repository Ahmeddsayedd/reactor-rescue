import { useId, type ReactNode } from 'react';
import { CrewRoster } from './crew-roster.tsx';
import { stationIncidents } from './reactor-incidents.ts';
import type { RoomSnapshot } from './room-connection.ts';

const CRITICAL_HEAT = 80;

function formatCountdown(ticks: number) {
  const seconds = Math.max(0, ticks);
  return [Math.floor(seconds / 60), seconds % 60].map((part) => String(part).padStart(2, '0')).join(':');
}

function ResourceIndicator({ label, resource, value, critical, warning }: {
  label: string;
  resource: 'temperature' | 'energy' | 'integrity';
  value: number;
  critical: boolean;
  warning: boolean;
}) {
  const labelId = useId();
  const conditionId = useId();
  const condition = critical ? 'Critical' : warning ? 'Warning' : 'Stable';
  return <article className="dashboard-card resource-card" data-resource={resource} data-condition={condition}>
    <div className="resource-heading">
      <h3 id={labelId}>{label}</h3>
      <span className="resource-condition" id={conditionId}>{condition}</span>
    </div>
    <p className="resource-reading" aria-hidden="true">{value}<span> / 100</span></p>
    <meter min={0} max={100} value={value} aria-labelledby={labelId} aria-describedby={conditionId} />
  </article>;
}

function RoundStatus({ room }: { room: RoomSnapshot }) {
  const { criticalExposureTicks, cooperationComplete, coordinatedRepairRequest } = room;
  const requestingSeat = coordinatedRepairRequest && room.crew[coordinatedRepairRequest.requestingSeatId];

  return <section className="dashboard-card dashboard-status" aria-labelledby="round-status-title">
    <h2 id="round-status-title">Round status</h2>
    <dl>
      <div>
        <dt>Critical heat exposure</dt>
        <dd>{criticalExposureTicks} consecutive {criticalExposureTicks === 1 ? 'tick' : 'ticks'}</dd>
      </div>
      <div>
        <dt>Coordinated repair <span className="dashboard-muted">· Required</span></dt>
        <dd>{cooperationComplete ? 'Complete' : coordinatedRepairRequest ? 'Awaiting confirmation' : 'Pending request'}</dd>
        {!cooperationComplete && coordinatedRepairRequest && <dd className="dashboard-muted">
          {requestingSeat && <>Requested by {requestingSeat.displayName}. </>}
          Confirmation open through round tick {coordinatedRepairRequest.lastEligibleTick}.
        </dd>}
      </div>
    </dl>
  </section>;
}

function ReactorAlerts({ room }: { room: RoomSnapshot }) {
  const { activeIncident, incidentExpirationTick, elapsedTicks, temperature, energy, integrity } = room;
  const incident = activeIncident && stationIncidents[activeIncident];
  const criticalHeat = temperature >= CRITICAL_HEAT;
  return <section className="dashboard-alerts" aria-label="Reactor alerts">
    <div className="dashboard-card dashboard-incident" data-active={!!incident}>
      <div>
        <h2>{incident ? 'Active station incident' : 'Station incidents'}</h2>
        <p><strong>{incident?.name ?? 'No active incident'}</strong></p>
        {incident && <p>{incident.effect}</p>}
      </div>
      {incident && incidentExpirationTick !== undefined && <p className="dashboard-incident-clock">
        {formatCountdown(incidentExpirationTick - elapsedTicks)} remaining
      </p>}
    </div>
    {(criticalHeat || energy === 0 || integrity === 0) && <div className="dashboard-card dashboard-critical">
      <h2>Critical reactor conditions</h2>
      <ul>
        {criticalHeat && <li><strong>Critical heat.</strong> Heat at 80 or above costs 2 integrity per tick.</li>}
        {energy === 0 && <li><strong>Energy depleted.</strong> An empty reserve costs 1 integrity per tick.</li>}
        {integrity === 0 && <li><strong>Integrity depleted.</strong> System integrity has reached zero.</li>}
      </ul>
    </div>}
  </section>;
}

export function ReactorDashboard({ room, localSeatId, children }: { room: RoomSnapshot; localSeatId?: string; children?: ReactNode }) {
  const { temperature, energy, integrity, durationTicks, elapsedTicks } = room;
  // Warning boundaries are the documented deadline targets. Critical boundaries mark active damage or failure.
  return <>
    <header className="dashboard-header">
      <div>
        <p className="tagline">Round in progress</p>
        <h1>Reactor dashboard</h1>
      </div>
      <div className="dashboard-clock" role="timer" aria-labelledby="round-clock-label">
        <span id="round-clock-label">Round time remaining</span>
        <strong>{formatCountdown(durationTicks - elapsedTicks)}</strong>
      </div>
    </header>
    <section className="dashboard-telemetry" aria-labelledby="reactor-telemetry-title">
      <h2 id="reactor-telemetry-title">Reactor telemetry</h2>
      <div className="dashboard-resources">
        <ResourceIndicator label="Reactor temperature" resource="temperature" value={temperature}
          critical={temperature >= CRITICAL_HEAT} warning={temperature > 65} />
        <ResourceIndicator label="Energy reserves" resource="energy" value={energy}
          critical={energy === 0} warning={energy < 20} />
        <ResourceIndicator label="System integrity" resource="integrity" value={integrity}
          critical={integrity === 0} warning={integrity < 60} />
      </div>
    </section>
    <ReactorAlerts room={room} />
    {children}
    <div className="dashboard-details">
      <RoundStatus room={room} />
      <CrewRoster room={room} localSeatId={localSeatId} />
    </div>
  </>;
}
