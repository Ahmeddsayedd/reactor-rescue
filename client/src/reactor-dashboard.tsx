import { useId, type ReactNode } from 'react';
import { CrewRoster } from './crew-roster.tsx';
import { CRITICAL_HEAT, reactorConditions, type ResourceCondition } from './reactor-condition.ts';
import { ReactorCore } from './reactor-core.tsx';
import { stationIncidents } from './reactor-incidents.ts';
import type { RoomSnapshot } from './room-connection.ts';
import { formatRoundTime } from './round-time.ts';

function ResourceIndicator({ label, resource, value, condition }: {
  label: string;
  resource: 'temperature' | 'energy' | 'integrity';
  value: number;
  condition: ResourceCondition;
}) {
  const labelId = useId();
  const conditionId = useId();
  return <article className="dashboard-card resource-card" data-resource={resource} data-condition={condition}>
    <div className="resource-heading">
      <h3 id={labelId}>{label}</h3>
      <span className="resource-condition" id={conditionId}>{condition}</span>
    </div>
    <p className="resource-reading" aria-hidden="true">{value}<span> / 100</span></p>
    <meter min={0} max={100} value={value} aria-labelledby={labelId} aria-describedby={conditionId} aria-valuetext={`${value} out of 100`} />
  </article>;
}

function RepairObjective({ room, localSeatId }: { room: RoomSnapshot; localSeatId?: string }) {
  const { cooperationComplete, coordinatedRepairRequest } = room;
  const requestingSeat = coordinatedRepairRequest && room.crew[coordinatedRepairRequest.requestingSeatId];
  return <section className="dashboard-objective" aria-label="Mandatory coordinated repair">
    <p><strong>Required to win: Coordinated repair</strong> · {
      cooperationComplete ? 'Complete' : coordinatedRepairRequest ? 'Awaiting confirmation' : 'Request needed'
    }</p>
    {!cooperationComplete && (coordinatedRepairRequest
      ? <p>
          {requestingSeat && <>Requested by {requestingSeat.displayName}. </>}
          {coordinatedRepairRequest.requestingSeatId === localSeatId
            ? 'Ask another crew seat to confirm.'
            : 'Use Assist coordinated repair if you are in a different crew seat.'}
          {' '}Confirmation open through round tick {coordinatedRepairRequest.lastEligibleTick}.
        </p>
      : <p>Request coordinated repair, then have a different crew seat confirm it before time runs out.</p>)}
  </section>;
}

function RoundStatus({ room }: { room: RoomSnapshot }) {
  const { criticalExposureTicks } = room;
  return <section className="dashboard-card dashboard-status" aria-labelledby="round-status-title">
    <h2 id="round-status-title">Round status</h2>
    <dl>
      <div>
        <dt>Critical heat exposure</dt>
        <dd>{criticalExposureTicks} consecutive {criticalExposureTicks === 1 ? 'tick' : 'ticks'}</dd>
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
        {formatRoundTime(incidentExpirationTick - elapsedTicks)} remaining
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

export function ReactorTelemetry({ room, stale = false }: { room: RoomSnapshot; stale?: boolean }) {
  const { temperature, energy, integrity } = room;
  const conditions = reactorConditions(room);
  const coreCondition = Object.values(conditions).includes('Critical') ? 'Critical'
    : Object.values(conditions).includes('Warning') ? 'Warning' : 'Stable';
  return <section className="dashboard-telemetry" aria-labelledby="reactor-telemetry-title" data-stale={stale || undefined}>
    <h2 id="reactor-telemetry-title">{stale ? 'Stale reactor telemetry' : 'Reactor telemetry'}</h2>
    {stale && <p>Last received readings. The reactor may have changed since the connection dropped.</p>}
    <ReactorCore temperature={temperature} condition={coreCondition} />
    <div className="dashboard-resources">
      <ResourceIndicator label="Reactor temperature" resource="temperature" value={temperature}
        condition={conditions.temperature} />
      <ResourceIndicator label="Energy reserves" resource="energy" value={energy}
        condition={conditions.energy} />
      <ResourceIndicator label="System integrity" resource="integrity" value={integrity}
        condition={conditions.integrity} />
    </div>
  </section>;
}

export function ReactorDashboard({ room, localSeatId, children }: { room: RoomSnapshot; localSeatId?: string; children?: ReactNode }) {
  const { durationTicks, elapsedTicks } = room;
  const conditions = reactorConditions(room);
  const warnings = [conditions.temperature === 'Critical' && 'Critical heat', conditions.energy === 'Critical' && 'Energy depleted',
    conditions.integrity === 'Critical' && 'Integrity depleted'].filter(Boolean).join(' · ');
  return <>
    <header className="dashboard-header" data-critical={!!warnings}>
      <div>
        <p className="tagline">Round in progress</p>
        <h1 id="reactor-dashboard-title" tabIndex={-1}>Reactor dashboard</h1>
        {warnings && <p className="dashboard-header-warning">{warnings}</p>}
      </div>
      <div className="dashboard-clock" role="timer" aria-labelledby="round-clock-label">
        <span id="round-clock-label">Round time remaining</span>
        <strong>{formatRoundTime(durationTicks - elapsedTicks)}</strong>
      </div>
      <RepairObjective room={room} localSeatId={localSeatId} />
    </header>
    <ReactorTelemetry room={room} />
    <ReactorAlerts room={room} />
    <div className="dashboard-workspace">
      {children}
      <div className="dashboard-details">
        <RoundStatus room={room} />
        <CrewRoster room={room} localSeatId={localSeatId} />
      </div>
    </div>
  </>;
}
