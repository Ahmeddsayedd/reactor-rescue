import type { RoomSnapshot } from './room-connection.ts';

export const CRITICAL_HEAT = 80;

export function reactorConditions({ temperature, energy, integrity }: Pick<RoomSnapshot, 'temperature' | 'energy' | 'integrity'>) {
  // Warning boundaries are deadline targets. Critical readings mark damage or failure.
  return {
    temperature: temperature >= CRITICAL_HEAT ? 'Critical' : temperature > 65 ? 'Warning' : 'Stable',
    energy: energy === 0 ? 'Critical' : energy < 20 ? 'Warning' : 'Stable',
    integrity: integrity === 0 ? 'Critical' : integrity < 60 ? 'Warning' : 'Stable',
  } as const;
}

export type ResourceCondition = ReturnType<typeof reactorConditions>[keyof ReturnType<typeof reactorConditions>];
