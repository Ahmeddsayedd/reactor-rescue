import type { ActionRequest } from '../../shared/src/multiplayer.ts';
import { isActionId, isPlayerRole } from './action-validation.ts';
import {
  CRITICAL_TEMPERATURE, getCoolingReduction, getCoolingRejection, getPowerRoutingRecovery,
  getPowerRoutingRejection, getPowerRoutingTemperature, type ReactorActionState,
} from './reactor-simulation.ts';
import type { SynchronizedRoomState } from './room-state.ts';

const COOLING_THRESHOLD = 60;
const POWER_ROUTING_THRESHOLD = 45;
const URGENT_POWER_ROUTING_THRESHOLD = 20;

type Decision = {
  priority: 'normal' | 'urgent';
  action: Extract<ActionRequest, { scope: 'round' }>;
};
type CoolingDecision = Decision & { expectedTemperatureReduction: number };
type PowerRoutingDecision = Decision & { expectedEnergyRecovery: number };

/** Evaluate one bot seat. The caller supplies a request ID and passes the action to the round dispatcher. */
export function decideBotAction(
  { phase, roundId, crew }: Pick<SynchronizedRoomState, 'phase' | 'roundId' | 'crew'>,
  simulation: ReactorActionState,
  seatId: string,
  requestId: string,
): CoolingDecision | PowerRoutingDecision | undefined {
  if (phase !== 'active' || !isActionId(roundId) || !isActionId(requestId)) return;
  const seat = crew.get(seatId);
  if (!seat?.isBot || !isPlayerRole(seat.role)) return;
  const { temperature, energy } = simulation.readings;
  const request = { scope: 'round', roundId, requestId } as const;

  const cooling: CoolingDecision | undefined =
    temperature >= COOLING_THRESHOLD && !getCoolingRejection(simulation, seatId)
      ? {
          priority: temperature >= CRITICAL_TEMPERATURE ? 'urgent' : 'normal',
          expectedTemperatureReduction: getCoolingReduction(seat.role),
          action: { ...request, intent: { kind: 'cool' } },
        }
      : undefined;
  const routing: PowerRoutingDecision | undefined =
    energy <= POWER_ROUTING_THRESHOLD && getPowerRoutingTemperature(temperature) < CRITICAL_TEMPERATURE
      && !getPowerRoutingRejection(simulation, seatId)
      ? {
          priority: energy <= URGENT_POWER_ROUTING_THRESHOLD ? 'urgent' : 'normal',
          expectedEnergyRecovery: getPowerRoutingRecovery(seat.role),
          action: { ...request, intent: { kind: 'route-power' } },
        }
      : undefined;

  if (cooling?.priority === 'urgent') return cooling;
  if (routing?.priority === 'urgent') return routing;
  return cooling ?? routing;
}
