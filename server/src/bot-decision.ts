import type { ActionRequest, RoundIntent } from '../../shared/src/multiplayer.ts';
import { isActionId, isPlayerRole } from './action-validation.ts';
import {
  CRITICAL_TEMPERATURE, getCoolingReduction, getCoolingRejection, getCoordinatedRepairConfirmationRejection,
  getCoordinatedRepairRequestRejection, getEmergencyShutdownArmRejection, getEmergencyShutdownConfirmationRejection,
  getPowerRoutingRecovery, getPowerRoutingRejection, getPowerRoutingTemperature, getRepairRecovery, getRepairRejection,
  type ReactorActionState,
} from './reactor-simulation.ts';
import type { SynchronizedRoomState } from './room-state.ts';

const COOLING_THRESHOLD = 60;
const POWER_ROUTING_THRESHOLD = 45;
const URGENT_POWER_ROUTING_THRESHOLD = 20;
const REPAIR_THRESHOLD = 75;
const URGENT_REPAIR_THRESHOLD = 40;
const SHUTDOWN_ARM_THRESHOLD = 90;

type Decision = {
  priority: 'normal' | 'urgent';
  action: Extract<ActionRequest, { scope: 'round' }>;
};
type CoolingDecision = Decision & { expectedTemperatureReduction: number };
type PowerRoutingDecision = Decision & { expectedEnergyRecovery: number };
type RepairDecision = Decision & { expectedIntegrityRecovery: number };

/** Evaluate one bot seat. The caller supplies a request ID and passes the action to the round dispatcher. */
export function decideBotAction(
  { phase, roundId, crew }: Pick<SynchronizedRoomState, 'phase' | 'roundId' | 'crew'>,
  simulation: ReactorActionState,
  seatId: string,
  requestId: string,
): Decision | CoolingDecision | PowerRoutingDecision | RepairDecision | undefined {
  if (phase !== 'active' || !isActionId(roundId) || !isActionId(requestId)) return;
  const seat = crew.get(seatId);
  if (!seat?.isBot || !isPlayerRole(seat.role)) return;
  const { temperature, energy, integrity } = simulation.readings;
  const candidate = (intent: RoundIntent, priority: Decision['priority']): Decision => ({
    priority,
    action: { scope: 'round', roundId, requestId, intent },
  });

  const shutdownRequest = simulation.shutdown.request;
  if (shutdownRequest && !getEmergencyShutdownConfirmationRejection(simulation, seatId, shutdownRequest.id)) {
    return candidate({ kind: 'confirm-emergency-shutdown', cooperationRequestId: shutdownRequest.id }, 'urgent');
  }

  const cooling: CoolingDecision | undefined =
    temperature >= COOLING_THRESHOLD && !getCoolingRejection(simulation, seatId)
      ? {
          ...candidate({ kind: 'cool' }, temperature >= CRITICAL_TEMPERATURE ? 'urgent' : 'normal'),
          expectedTemperatureReduction: getCoolingReduction(seat.role),
        }
      : undefined;
  if (cooling?.priority === 'urgent') return cooling;

  if (temperature >= SHUTDOWN_ARM_THRESHOLD && !getEmergencyShutdownArmRejection(simulation, seatId)) {
    return candidate({ kind: 'arm-emergency-shutdown' }, 'urgent');
  }

  const repairRequest = simulation.cooperation.request;
  // Bots can assist a human request or open one for a human to confirm.
  if (repairRequest && crew.get(repairRequest.requestingSeatId)?.isBot === false
    && !getCoordinatedRepairConfirmationRejection(simulation, seatId, repairRequest.id)) {
    return candidate({ kind: 'confirm-coordinated-repair', cooperationRequestId: repairRequest.id }, 'urgent');
  }

  const routing: PowerRoutingDecision | undefined =
    energy <= POWER_ROUTING_THRESHOLD && getPowerRoutingTemperature(temperature) < CRITICAL_TEMPERATURE
      && !getPowerRoutingRejection(simulation, seatId)
      ? {
          ...candidate({ kind: 'route-power' }, energy <= URGENT_POWER_ROUTING_THRESHOLD ? 'urgent' : 'normal'),
          expectedEnergyRecovery: getPowerRoutingRecovery(seat.role),
        }
      : undefined;
  if (routing?.priority === 'urgent') return routing;

  const repair: RepairDecision | undefined = integrity <= REPAIR_THRESHOLD && !getRepairRejection(simulation, seatId)
    ? {
        ...candidate({ kind: 'repair' }, integrity <= URGENT_REPAIR_THRESHOLD ? 'urgent' : 'normal'),
        expectedIntegrityRecovery: getRepairRecovery(seat.role),
      }
    : undefined;
  if (repair?.priority === 'urgent') return repair;

  if ((integrity <= REPAIR_THRESHOLD || !simulation.cooperation.complete)
    && !getCoordinatedRepairRequestRejection(simulation, seatId)) {
    return candidate({ kind: 'request-coordinated-repair' }, 'normal');
  }
  return cooling ?? routing ?? repair;
}
