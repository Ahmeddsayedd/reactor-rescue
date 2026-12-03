import type { ActionRejectionCode, RoundIntent } from '../../shared/src/multiplayer.ts';

export type ReactorScenarioStep = {
  tick: number;
  actor: 'engineer' | 'operator';
  kind: RoundIntent['kind'];
  repeat?: true;
  rejection?: ActionRejectionCode;
};

export type ReactorScenarioOptions = { coordinatedRepair: boolean; finalPowerRoute: boolean };

/** Ordered post-tick intents. The driver resolves cooperative request IDs from the current round. */
export function reactorScenario({ coordinatedRepair, finalPowerRoute }: ReactorScenarioOptions): ReactorScenarioStep[] {
  const steps: ReactorScenarioStep[] = [
    { tick: 40, actor: 'engineer', kind: 'arm-emergency-shutdown' },
    { tick: 40, actor: 'engineer', kind: 'confirm-emergency-shutdown', rejection: 'same-seat' },
    { tick: 40, actor: 'operator', kind: 'confirm-emergency-shutdown', repeat: true },
    { tick: 42, actor: 'engineer', kind: 'repair' },
  ];

  for (let tick = 41; tick <= 171; tick += 10) {
    steps.push({ tick, actor: 'operator', kind: 'route-power' }, { tick, actor: 'engineer', kind: 'cool' });
  }
  if (coordinatedRepair) {
    steps.push(
      { tick: 60, actor: 'engineer', kind: 'request-coordinated-repair' },
      { tick: 63, actor: 'operator', kind: 'confirm-coordinated-repair', repeat: true },
    );
  } else {
    // At 98 integrity either repair caps at 100 and spends eight energy.
    steps.push({ tick: 63, actor: 'engineer', kind: 'repair' });
  }
  if (finalPowerRoute) steps.push({ tick: 177, actor: 'operator', kind: 'route-power' });
  return steps.sort((left, right) => left.tick - right.tick);
}
