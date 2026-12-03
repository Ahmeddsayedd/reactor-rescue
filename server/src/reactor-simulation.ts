import type { ActionAcknowledgement, ActionRequest, CooperationRequestId } from '../../shared/src/multiplayer.ts';

type RoundAction = Extract<ActionRequest, { scope: 'round' }>;
type RoundAcknowledgement = Extract<ActionAcknowledgement, { scope: 'round' }>;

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
    criticalExposureTicks: 0,
    queuedActions: [] as { seatId: string; action: RoundAction }[],
    cooldownsBySeat: new Map<string, Map<RoundAction['intent']['kind'], number>>(),
    acknowledgementsBySeat: new Map<string, Map<string, RoundAcknowledgement>>(),
    cooperation: { complete: false, request: null as CooperationRequest | null },
  };
}

export function advanceReactorHeat(simulation: ReturnType<typeof initializeReactorSimulation>) {
  const { readings } = simulation;
  readings.temperature = Math.max(0, Math.min(100, readings.temperature + 1));
  simulation.criticalExposureTicks = readings.temperature >= 80
    ? simulation.criticalExposureTicks + 1
    : 0;
}

export function consumeReactorEnergy(simulation: ReturnType<typeof initializeReactorSimulation>) {
  const { readings } = simulation;
  readings.energy = Math.max(0, Math.min(100, readings.energy - 1));
}

/** Call after other action checks pass, before applying the accepted effects. */
export function trySpendReactorEnergy(simulation: ReturnType<typeof initializeReactorSimulation>, cost: number) {
  const { readings } = simulation;
  if (!Number.isInteger(cost) || cost < 0 || cost > readings.energy) return false;
  readings.energy -= cost;
  return true;
}
