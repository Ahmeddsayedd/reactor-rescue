import type {
  ActionRequest, CooperationRequestId, PlayerRole, RoundOutcome, StationIncidentKind,
} from '../../shared/src/multiplayer.ts';
import type { RoundActionHistory } from './round-action-dispatcher.ts';

type RoundAction = Extract<ActionRequest, { scope: 'round' }>;
export const CRITICAL_TEMPERATURE = 80;
const COOLING_COST = 6;
const COOLING_REDUCTION = 10;
const ENGINEER_COOLING_REDUCTION = 12;
const COOLING_COOLDOWN_TICKS = 4;
const ROUTING_RECOVERY = 18;
const OPERATOR_ROUTING_RECOVERY = 20;
const ROUTING_HEAT = 1;
const ROUTING_COOLDOWN_TICKS = 6;
const REPAIR_COST = 8;
const REPAIR_RECOVERY = 10;
const TECHNICIAN_REPAIR_RECOVERY = 14;
const REPAIR_COOLDOWN_TICKS = 5;
const COORDINATED_REPAIR_WINDOW = 8;
const COMMANDER_REPAIR_WINDOW = 10;
const COORDINATED_REQUEST_COOLDOWN_TICKS = 6;
const COORDINATED_REPAIR_COST = 8;
const COORDINATED_REPAIR_RECOVERY = 16;
const SHUTDOWN_MINIMUM_TEMPERATURE = 80;
const SHUTDOWN_WINDOW = 6;
const COMMANDER_SHUTDOWN_WINDOW = 9;
const SHUTDOWN_ARM_COOLDOWN_TICKS = 10;
const SHUTDOWN_COST = 12;
const SHUTDOWN_TEMPERATURE_REDUCTION = 30;

type StationIncident = Readonly<{
  kind: StationIncidentKind;
  activationTick: number;
  expirationTick: number;
  heat: number;
  energyCost: number;
  damage: number;
}>;

const STATION_INCIDENTS: readonly StationIncident[] = [
  { kind: 'cooling-malfunction', activationTick: 40, expirationTick: 50, heat: 1, energyCost: 0, damage: 0 },
  { kind: 'power-fluctuation', activationTick: 90, expirationTick: 102, heat: 0, energyCost: 2, damage: 0 },
  { kind: 'structural-instability', activationTick: 140, expirationTick: 155, heat: 1, energyCost: 1, damage: 1 },
];

type ReactorReadings = {
  temperature: number;
  energy: number;
  integrity: number;
  elapsedTicks: number;
  durationTicks: number;
};

export const initialReactorReadings = Object.freeze<ReactorReadings>({
  temperature: 40,
  energy: 70,
  integrity: 90,
  elapsedTicks: 0,
  durationTicks: 180,
});

type CooperationRequest = {
  id: CooperationRequestId;
  requestingSeatId: string;
  lastEligibleTick: number;
};

/** Allocate all mutable simulation data at launch, including when a room is reused. */
export function initializeReactorSimulation() {
  return {
    readings: { ...initialReactorReadings },
    activeIncident: undefined as StationIncident | undefined,
    criticalExposureTicks: 0,
    queuedActions: [] as { seatId: string; action: RoundAction }[],
    cooldownsBySeat: new Map<string, Map<RoundAction['intent']['kind'], number>>(),
    acknowledgementsBySeat: new Map() as RoundActionHistory,
    cooperation: { complete: false, request: null as CooperationRequest | null },
    shutdown: { used: false, request: null as CooperationRequest | null },
  };
}

export function advanceReactorTick(simulation: ReturnType<typeof initializeReactorSimulation>) {
  const tick = ++simulation.readings.elapsedTicks;
  const incident = STATION_INCIDENTS.find(({ activationTick, expirationTick }) =>
    activationTick <= tick && tick < expirationTick);
  simulation.activeIncident = incident;
  expireCooperationRequests(simulation);
  advanceReactorHeat(simulation, incident?.heat);
  consumeReactorEnergy(simulation, incident?.energyCost);
  applyReactorDamage(simulation, incident?.damage);
}

export function evaluateRoundOutcome(
  { readings, cooperation }: ReturnType<typeof initializeReactorSimulation>,
): RoundOutcome | undefined {
  if (readings.temperature === 100) return { result: 'defeat', reason: 'meltdown' };
  if (readings.integrity === 0) return { result: 'defeat', reason: 'system-failure' };
  if (readings.elapsedTicks !== readings.durationTicks) return;
  if (readings.temperature > 65 || readings.energy < 20 || readings.integrity < 60) {
    return { result: 'defeat', reason: 'unstable-reactor' };
  }
  if (!cooperation.complete) return { result: 'defeat', reason: 'cooperation-incomplete' };
  return { result: 'victory', reason: 'stabilized' };
}

export function advanceReactorHeat(simulation: ReturnType<typeof initializeReactorSimulation>, extraHeat = 0) {
  const { readings } = simulation;
  readings.temperature = Math.max(0, Math.min(100, readings.temperature + 1 + extraHeat));
  simulation.criticalExposureTicks = readings.temperature >= CRITICAL_TEMPERATURE
    ? simulation.criticalExposureTicks + 1
    : 0;
}

export function consumeReactorEnergy(simulation: ReturnType<typeof initializeReactorSimulation>, extraCost = 0) {
  const { readings } = simulation;
  readings.energy = Math.max(0, Math.min(100, readings.energy - 1 - extraCost));
}

/** Apply post-drift stress and report whether integrity is depleted. */
export function applyReactorDamage(simulation: ReturnType<typeof initializeReactorSimulation>, directDamage = 0) {
  const { readings } = simulation;
  const heatDamage = readings.temperature >= CRITICAL_TEMPERATURE ? 2 : 0;
  const energyDamage = readings.energy === 0 ? 1 : 0;
  readings.integrity = Math.max(0, Math.min(100, readings.integrity - heatDamage - energyDamage - directDamage));
  return readings.integrity === 0;
}

/** Call after other action checks pass, before applying the accepted effects. */
export function trySpendReactorEnergy(simulation: ReturnType<typeof initializeReactorSimulation>, cost: number) {
  const { readings } = simulation;
  if (!Number.isInteger(cost) || cost < 0 || cost > readings.energy) return false;
  readings.energy -= cost;
  return true;
}

export type ReactorActionState = Pick<ReturnType<typeof initializeReactorSimulation>,
  'readings' | 'cooldownsBySeat' | 'cooperation' | 'shutdown'>;

export function getCoolingRejection({ readings, cooldownsBySeat }: ReactorActionState, seatId: string) {
  if (readings.elapsedTicks < (cooldownsBySeat.get(seatId)?.get('cool') ?? 0)) return 'on-cooldown';
  if (readings.energy < COOLING_COST) return 'insufficient-energy';
}

export function getCoolingReduction(role: PlayerRole) {
  return role === 'engineer' ? ENGINEER_COOLING_REDUCTION : COOLING_REDUCTION;
}

export function coolReactor(
  simulation: ReturnType<typeof initializeReactorSimulation>,
  seatId: string,
  role: PlayerRole,
) {
  const { readings, cooldownsBySeat } = simulation;
  const rejection = getCoolingRejection(simulation, seatId);
  if (rejection) return rejection;
  readings.energy -= COOLING_COST;
  readings.temperature = Math.max(0, readings.temperature - getCoolingReduction(role));
  const seatCooldowns = cooldownsBySeat.get(seatId) ?? new Map<RoundAction['intent']['kind'], number>();
  seatCooldowns.set('cool', readings.elapsedTicks + COOLING_COOLDOWN_TICKS);
  cooldownsBySeat.set(seatId, seatCooldowns);
}

export function getPowerRoutingRejection({ readings, cooldownsBySeat }: ReactorActionState, seatId: string) {
  if (readings.elapsedTicks < (cooldownsBySeat.get(seatId)?.get('route-power') ?? 0)) return 'on-cooldown';
}

export function getPowerRoutingRecovery(role: PlayerRole) {
  return role === 'operator' ? OPERATOR_ROUTING_RECOVERY : ROUTING_RECOVERY;
}

export function getPowerRoutingTemperature(temperature: number) {
  return Math.min(100, temperature + ROUTING_HEAT);
}

export function routeReactorPower(
  simulation: ReturnType<typeof initializeReactorSimulation>,
  seatId: string,
  role: PlayerRole,
) {
  const { readings, cooldownsBySeat } = simulation;
  const rejection = getPowerRoutingRejection(simulation, seatId);
  if (rejection) return rejection;

  readings.energy = Math.min(100, readings.energy + getPowerRoutingRecovery(role));
  readings.temperature = getPowerRoutingTemperature(readings.temperature);
  const seatCooldowns = cooldownsBySeat.get(seatId) ?? new Map<RoundAction['intent']['kind'], number>();
  seatCooldowns.set('route-power', readings.elapsedTicks + ROUTING_COOLDOWN_TICKS);
  cooldownsBySeat.set(seatId, seatCooldowns);
}

export function getRepairRejection({ readings, cooldownsBySeat }: ReactorActionState, seatId: string) {
  if (readings.elapsedTicks < (cooldownsBySeat.get(seatId)?.get('repair') ?? 0)) return 'on-cooldown';
  if (readings.energy < REPAIR_COST) return 'insufficient-energy';
}

export function getRepairRecovery(role: PlayerRole) {
  return role === 'technician' ? TECHNICIAN_REPAIR_RECOVERY : REPAIR_RECOVERY;
}

export function repairReactor(simulation: ReactorActionState, seatId: string, role: PlayerRole) {
  const rejection = getRepairRejection(simulation, seatId);
  if (rejection) return rejection;
  const { readings, cooldownsBySeat } = simulation;
  readings.energy -= REPAIR_COST;
  readings.integrity = Math.min(100, readings.integrity + getRepairRecovery(role));
  const seatCooldowns = cooldownsBySeat.get(seatId) ?? new Map<RoundAction['intent']['kind'], number>();
  seatCooldowns.set('repair', readings.elapsedTicks + REPAIR_COOLDOWN_TICKS);
  cooldownsBySeat.set(seatId, seatCooldowns);
}

export function getCoordinatedRepairRequestRejection(
  { cooperation, cooldownsBySeat, readings: { elapsedTicks } }: ReactorActionState, seatId: string,
) {
  if (cooperation.complete) return 'cooperation-already-complete';
  if (cooperation.request && elapsedTicks <= cooperation.request.lastEligibleTick) return 'repair-request-already-open';
  if (elapsedTicks < (cooldownsBySeat.get(seatId)?.get('request-coordinated-repair') ?? 0)) return 'on-cooldown';
}

export function requestCoordinatedRepair(
  simulation: ReactorActionState, seatId: string, role: PlayerRole, id: CooperationRequestId,
) {
  const rejection = getCoordinatedRepairRequestRejection(simulation, seatId);
  if (rejection) return rejection;
  const { cooperation, cooldownsBySeat, readings: { elapsedTicks } } = simulation;
  const window = role === 'commander' ? COMMANDER_REPAIR_WINDOW : COORDINATED_REPAIR_WINDOW;
  cooperation.request = { id, requestingSeatId: seatId, lastEligibleTick: elapsedTicks + window };
  const seatCooldowns = cooldownsBySeat.get(seatId) ?? new Map<RoundAction['intent']['kind'], number>();
  seatCooldowns.set('request-coordinated-repair', elapsedTicks + COORDINATED_REQUEST_COOLDOWN_TICKS);
  cooldownsBySeat.set(seatId, seatCooldowns);
}

export function getCoordinatedRepairConfirmationRejection(
  { cooperation, readings }: ReactorActionState, seatId: string, id: CooperationRequestId,
) {
  if (cooperation.complete) return 'cooperation-already-complete';
  const { request } = cooperation;
  if (!request || request.id !== id || readings.elapsedTicks > request.lastEligibleTick) {
    return 'repair-request-not-active';
  }
  if (request.requestingSeatId === seatId) return 'same-seat';
  if (readings.energy < COORDINATED_REPAIR_COST) return 'insufficient-energy';
}

export function confirmCoordinatedRepair(simulation: ReactorActionState, seatId: string, id: CooperationRequestId) {
  const rejection = getCoordinatedRepairConfirmationRejection(simulation, seatId, id);
  if (rejection) return rejection;
  const { cooperation, readings } = simulation;
  readings.energy -= COORDINATED_REPAIR_COST;
  readings.integrity = Math.min(100, readings.integrity + COORDINATED_REPAIR_RECOVERY);
  cooperation.request = null;
  cooperation.complete = true;
}

export function getEmergencyShutdownArmRejection(
  { shutdown, cooldownsBySeat, readings }: ReactorActionState, seatId: string,
) {
  if (shutdown.used) return 'shutdown-already-used';
  if (readings.temperature < SHUTDOWN_MINIMUM_TEMPERATURE) return 'shutdown-temperature-too-low';
  if (shutdown.request) return 'shutdown-request-already-open';
  if (readings.elapsedTicks < (cooldownsBySeat.get(seatId)?.get('arm-emergency-shutdown') ?? 0)) return 'on-cooldown';
}

export function armEmergencyShutdown(
  simulation: ReactorActionState, seatId: string, role: PlayerRole, id: CooperationRequestId,
) {
  const rejection = getEmergencyShutdownArmRejection(simulation, seatId);
  if (rejection) return rejection;
  const { shutdown, cooldownsBySeat, readings } = simulation;
  const window = role === 'commander' ? COMMANDER_SHUTDOWN_WINDOW : SHUTDOWN_WINDOW;
  shutdown.request = { id, requestingSeatId: seatId, lastEligibleTick: readings.elapsedTicks + window };
  const seatCooldowns = cooldownsBySeat.get(seatId) ?? new Map<RoundAction['intent']['kind'], number>();
  seatCooldowns.set('arm-emergency-shutdown', readings.elapsedTicks + SHUTDOWN_ARM_COOLDOWN_TICKS);
  cooldownsBySeat.set(seatId, seatCooldowns);
}

export function getEmergencyShutdownConfirmationRejection(
  { shutdown, readings }: ReactorActionState, seatId: string, id: CooperationRequestId,
) {
  if (shutdown.used) return 'shutdown-already-used';
  const { request } = shutdown;
  if (!request || request.id !== id || readings.elapsedTicks > request.lastEligibleTick) {
    return 'shutdown-request-not-active';
  }
  if (request.requestingSeatId === seatId) return 'same-seat';
  if (readings.temperature < SHUTDOWN_MINIMUM_TEMPERATURE) return 'shutdown-temperature-too-low';
  if (readings.energy < SHUTDOWN_COST) return 'insufficient-energy';
}

export function confirmEmergencyShutdown(simulation: ReactorActionState, seatId: string, id: CooperationRequestId) {
  const rejection = getEmergencyShutdownConfirmationRejection(simulation, seatId, id);
  if (rejection) return rejection;
  const { shutdown, readings } = simulation;
  readings.energy -= SHUTDOWN_COST;
  readings.temperature = Math.max(0, readings.temperature - SHUTDOWN_TEMPERATURE_REDUCTION);
  shutdown.request = null;
  shutdown.used = true;
}

export function expireCooperationRequests(simulation: ReturnType<typeof initializeReactorSimulation>) {
  const { cooperation, shutdown, readings } = simulation;
  for (const pending of [cooperation, shutdown]) {
    if (pending.request && readings.elapsedTicks > pending.request.lastEligibleTick) {
      pending.request = null;
    }
  }
}
