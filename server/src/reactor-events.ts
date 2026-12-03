import type { ReactorEvent, RoundOutcome } from '../../shared/src/multiplayer.ts';
import type { initializeReactorSimulation } from './reactor-simulation.ts';
import { ReactorEventState, type SynchronizedRoomState } from './room-state.ts';

const MAX_REACTOR_EVENTS = 32;

export function recordReactorEvent(state: SynchronizedRoomState, tick: number, event: ReactorEvent) {
  const { reactorEvents } = state;
  const sequence = (reactorEvents.at(-1)?.sequence ?? 0) + 1;
  if (reactorEvents.length >= MAX_REACTOR_EVENTS) reactorEvents.shift();
  reactorEvents.push(new ReactorEventState({ ...event, tick, sequence }));
}

type Simulation = ReturnType<typeof initializeReactorSimulation>;
type Request = NonNullable<Simulation['cooperation']['request']>;
type RequestEvent = Extract<ReactorEvent, { requestType: string }>;

/** Derive public events before publishing the new simulation state into the room schema. */
export function recordReactorTransitions(state: SynchronizedRoomState, simulation: Simulation, outcome?: RoundOutcome) {
  const tick = simulation.readings.elapsedTicks;
  function record(event: ReactorEvent) {
    recordReactorEvent(state, tick, event);
  }

  const incident = simulation.activeIncident;
  if (state.activeIncident !== incident?.kind) {
    if (state.activeIncident && state.incidentExpirationTick !== undefined) {
      record({ kind: 'incident-ended', incident: state.activeIncident, expirationTick: state.incidentExpirationTick });
    }
    if (incident) record({ kind: 'incident-started', incident: incident.kind, expirationTick: incident.expirationTick });
  }

  if ((state.criticalExposureTicks > 0) !== (simulation.criticalExposureTicks > 0)) {
    record({ kind: simulation.criticalExposureTicks > 0 ? 'critical-exposure-started' : 'critical-exposure-cleared' });
  }

  function recordRequest(
    requestType: RequestEvent['requestType'], previous: Request | undefined, current: Request | null, completed: boolean,
  ) {
    if (previous?.id === current?.id) return;
    const request = current ?? previous;
    if (!request) return;
    record({
      kind: current ? 'request-opened' : completed ? 'request-completed' : 'request-expired',
      requestType, cooperationRequestId: request.id, requestingSeatId: request.requestingSeatId,
      lastEligibleTick: request.lastEligibleTick,
    });
  }

  recordRequest('coordinated-repair', state.coordinatedRepairRequest, simulation.cooperation.request, simulation.cooperation.complete);
  recordRequest('emergency-shutdown', state.emergencyShutdownRequest, simulation.shutdown.request, simulation.shutdown.used);
  if (outcome) record({ kind: 'round-ended', outcome: outcome.result, outcomeReason: outcome.reason });
}
