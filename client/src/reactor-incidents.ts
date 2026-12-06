import type { StationIncidentKind } from '../../shared/src/multiplayer.ts';

export const stationIncidents: Record<StationIncidentKind, { name: string; effect: string }> = {
  'cooling-malfunction': { name: 'Cooling malfunction', effect: 'Adds 1 extra heat per tick.' },
  'power-fluctuation': { name: 'Power fluctuation', effect: 'Consumes 2 extra energy per tick.' },
  'structural-instability': {
    name: 'Structural instability',
    effect: 'Adds 1 extra heat, consumes 1 extra energy and deals 1 direct integrity damage per tick.',
  },
};
