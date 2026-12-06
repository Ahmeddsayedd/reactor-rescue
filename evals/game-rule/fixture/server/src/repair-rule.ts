import { REPAIR_RECOVERY } from '../../shared/src/reactor-actions.ts';
import type { ActionRejectionCode, PlayerRole } from '../../shared/src/multiplayer.ts';
import type { ReactorActionState } from './reactor-simulation.ts';

export function getRepairRejection(state: ReactorActionState, seatId: string): ActionRejectionCode | undefined {
  void state;
  void seatId;
  // TODO Check the authoritative seat cooldown and available energy.
  return undefined;
}

export function getRepairRecovery(role: PlayerRole) {
  void role;
  // TODO Apply the Technician specialty.
  return REPAIR_RECOVERY;
}

export function repairReactor(state: ReactorActionState, seatId: string, role: PlayerRole) {
  const rejection = getRepairRejection(state, seatId);
  if (rejection) return rejection;
  // TODO Apply the complete bounded transition and set the seat cooldown.
  state.readings.integrity += getRepairRecovery(role);
}
