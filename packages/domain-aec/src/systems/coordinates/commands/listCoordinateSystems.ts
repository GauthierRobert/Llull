/** `list_coordinate_systems`: every coordinate system, elevation plane and radial grid of the document. */

import { ownValues } from '../../shared/own';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { getCoordinates } from '../model';

/**
 * @invariant pure query, definition order
 * @failure none: an empty document lists nothing
 */
export const listCoordinateSystems = defineCommand({
  name: 'list_coordinate_systems',
  description:
    'List the coordinate systems (define_coordinate_system), elevation planes (add_elevation_plane) and radial grids (add_radial_grid) of the document. ' +
    'data = { systems: [...], planes: [...], grids: [...] } in definition order.',
  annotations: { readOnly: true },
  params: z.object({}),
  run: (doc): CommandResult => {
    const slice = getCoordinates(doc);
    const systems = ownValues(slice.systems, slice.systemOrder);
    const planes = ownValues(slice.planes, slice.planeOrder);
    const grids = ownValues(slice.grids, slice.gridOrder);
    return {
      document: doc,
      summary: `${systems.length} coordinate system(s), ${planes.length} elevation plane(s), ${grids.length} radial grid(s).`,
      affected: [],
      data: { systems, planes, grids },
    };
  },
});
