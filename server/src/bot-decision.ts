import type { ActionRequest } from '../../shared/src/multiplayer.ts';
import { isActionId, isPlayerRole } from './action-validation.ts';
import { CRITICAL_TEMPERATURE, getCoolingReduction, getCoolingRejection } from './reactor-simulation.ts';
import type { SynchronizedRoomState } from './room-state.ts';

const COOLING_THRESHOLD = 60;

type CoolingDecision = {
  priority: 'normal' | 'urgent';
  expectedTemperatureReduction: number;
  action: Extract<ActionRequest, { scope: 'round' }>;
};

/** Evaluate one bot seat. The caller supplies a request ID and passes the action to the round dispatcher. */
export function decideBotAction(
  { phase, roundId, crew }: Pick<SynchronizedRoomState, 'phase' | 'roundId' | 'crew'>,
  simulation: Parameters<typeof getCoolingRejection>[0],
  seatId: string,
  requestId: string,
): CoolingDecision | undefined {
  if (phase !== 'active' || !isActionId(roundId) || !isActionId(requestId)) return;
  const seat = crew.get(seatId);
  if (!seat?.isBot || !isPlayerRole(seat.role)) return;
  const { temperature } = simulation.readings;
  if (temperature < COOLING_THRESHOLD || getCoolingRejection(simulation, seatId)) return;

  return {
    priority: temperature >= CRITICAL_TEMPERATURE ? 'urgent' : 'normal',
    expectedTemperatureReduction: getCoolingReduction(seat.role),
    action: { scope: 'round', roundId, requestId, intent: { kind: 'cool' } },
  };
}
