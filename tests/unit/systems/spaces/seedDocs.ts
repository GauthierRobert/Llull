/** Documents with spaces / coordinates data for the plugin-slice fuzz seeds (`tests/helpers/pluginSliceSeeds.ts`). */

import type { CadDocument } from '@core/model/types';
import { createEmptyDocument } from '@core/model/types';
import { apply } from '../../../helpers/commandAssertions';
import { box, equipmentScene } from './fixtures';

/** The SC-S3P-06 scene with a keep-out, a hazardous zone in a parent area, a rated pump and an attached maintenance space. */
export function spacesDoc(): CadDocument {
  let doc = apply(equipmentScene(), 'define_space', { name: 'AREA-200', kind: 'area', box: box([0, 0, 0], [10000, 6000, 6000]) });
  doc = apply(doc, 'define_space', { name: 'KO-1', kind: 'keep_out', box: box([14000, 1000, 0], [16000, 3000, 3000]) });
  doc = apply(doc, 'define_space', {
    name: 'HAZ-1',
    kind: 'hazardous',
    parentId: 'AREA-200',
    prism: {
      polygon: [
        [0, 0],
        [4000, 0],
        [4000, 4000],
      ],
      zMin: 0,
      zMax: 3000,
    },
    hazard: { zone: 1, gasGroup: 'IIB', tClass: 'T3' },
  });
  doc = apply(doc, 'set_ex_rating', { objectIds: ['P-201'], category: 2, gasGroup: 'IIB', tClass: 'T4' });
  return apply(doc, 'attach_space', { objectId: 'P-201', kind: 'maintenance', offset: [1500, 0, 0], size: [1000, 1000, 1200] });
}

/** A rotated system, an elevation plane and a radial grid in it, ship / alignment / map frames and an active system. */
export function coordinatesDoc(): CadDocument {
  let doc = apply(createEmptyDocument(), 'define_coordinate_system', { name: 'PLANT', origin: [100000, 50000, 0], rotationDegCcw: 30 });
  doc = apply(doc, 'add_elevation_plane', { name: 'TOS', elevationMm: 6000, system: 'PLANT' });
  doc = apply(doc, 'add_radial_grid', {
    name: 'R1',
    centre: [0, 0],
    anglesDeg: [0, 90],
    radiiMm: [1000, 2000],
    labels: ['A', 'B'],
    system: 'PLANT',
  });
  doc = apply(doc, 'define_ship_frames', {
    name: 'HULL',
    spacingTable: [
      { fromFrame: 0, spacingMm: 700 },
      { fromFrame: 20, spacingMm: 600 },
    ],
  });
  doc = apply(doc, 'define_alignment_frame', {
    name: 'TUN',
    startStation: 1000,
    azimuthDeg: 60,
    segments: [{ kind: 'arc', length: 500, radius: 800, turn: 'left' }],
  });
  doc = apply(doc, 'define_map_conversion', {
    eastings: 500000,
    northings: 5700000,
    height: 100,
    xAxisAbscissa: 0.8660254,
    xAxisOrdinate: 0.5,
    epsg: 32631,
  });
  return apply(doc, 'set_active_coordinate_system', { frame: 'PLANT' });
}
