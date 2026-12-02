/** `list_coordinate_systems`: every coordinate system, elevation plane and radial grid of the document. */

import { ownValues } from '../../shared/own';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { listFrames } from '../frames';
import { effectiveMapConversion } from '../mapConversion';
import { getCoordinates } from '../model';

/**
 * @invariant pure query, definition order
 * @failure none: an empty document lists nothing
 */
export const listCoordinateSystems = defineCommand({
  name: 'list_coordinate_systems',
  description:
    'List every frame of the document and its planes and grids: coordinate systems (define_coordinate_system), ship frames (define_ship_frames), alignment frames (define_alignment_frame), the map conversion ' +
    '(define_map_conversion, or the site CRS), elevation planes (add_elevation_plane) and radial grids (add_radial_grid). data = { systems, planes, grids, ships, alignments, map: { ...conversion, source: "explicit" | "site_crs" } | null, ' +
    'active: { id, name, kind } | null (the frame set_active_coordinate_system chose), frames: [{ kind, id, name, axes }] } in definition order.',
  annotations: { readOnly: true },
  params: z.object({}),
  run: (doc): CommandResult => {
    const slice = getCoordinates(doc);
    const systems = ownValues(slice.systems, slice.systemOrder);
    const planes = ownValues(slice.planes, slice.planeOrder);
    const grids = ownValues(slice.grids, slice.gridOrder);
    const frames = listFrames(doc);
    const active = slice.active === undefined ? undefined : frames.find((frame) => frame.id === slice.active);
    const map = effectiveMapConversion(doc);
    return {
      document: doc,
      summary: `${systems.length} coordinate system(s), ${planes.length} elevation plane(s), ${grids.length} radial grid(s); ${frames.length} frame(s) in all${active === undefined ? '' : `, active ${active.name}`}.`,
      affected: [],
      data: {
        systems,
        planes,
        grids,
        ships: ownValues(slice.ships ?? {}, slice.shipOrder ?? []),
        alignments: ownValues(slice.alignments ?? {}, slice.alignmentOrder ?? []),
        map: map === undefined ? null : { ...map.map, source: map.source },
        active: active === undefined ? null : { id: active.id, name: active.name, kind: active.kind },
        frames: frames.map(({ kind, id, name, axes }) => ({ kind, id, name, axes })),
      },
    };
  },
});
