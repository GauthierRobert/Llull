/** A realistic heavy scene for the drawing budgets: a 5 x 5 field of vertical vessels (ellipsoidal heads, skirts: about 100 000 display triangles each) beside the piped rack with hangers of the supports fixtures. */

import type { CadDocument } from '@core/model/types';
import { apply } from '../../../helpers/commandAssertions';
import { HANGERS, supportScene } from '../supports/fixtures';

const vessel = (tag: string, x: number, y: number): Record<string, unknown> => ({
  tag,
  name: tag,
  orientation: 'vertical',
  location: [x, y],
  insideDiameter: 1600,
  tangentLength: 4000,
  heads: { top: { type: 'ellipsoidal', ratio: 2 }, bottom: { type: 'ellipsoidal', ratio: 2 } },
  shellThickness: 10,
  headThickness: 10,
  corrosionAllowance: 3,
  support: { type: 'skirt', height: 1000, thickness: 10 },
  design: {
    pressure: { value: 1, unit: 'MPa' },
    temperatureC: 150,
    material: 'SA-516Gr70',
    allowableStress: { value: 137.9, unit: 'MPa', source: 'userinput' },
    jointEfficiency: { shell: 1, heads: 1 },
    materialDensityKgM3: 7850,
  },
});

export function vesselRack(rows = 5): CadDocument {
  let doc = apply(supportScene(), 'place_supports', HANGERS);
  for (let i = 0; i < rows; i += 1)
    for (let j = 0; j < rows; j += 1) doc = apply(doc, 'add_vessel', vessel(`V-${i}-${j}`, 20000 + i * 2500, j * 2500));
  doc = apply(doc, 'define_space', {
    name: 'ALL',
    kind: 'drawing_volume',
    box: { min: [-2000, -2000, -100], max: [20000 + rows * 2500, Math.max(rows * 2500, 8000), 9000] },
  });
  return apply(doc, 'define_view_style', {
    id: 'heavy',
    rules: [
      { filter: { kinds: ['equipment'] }, graphic: { outline: true, showHidden: true }, label: '{tag}' },
      { filter: { kinds: ['pipe_run'] }, graphic: { doubleLineFromDn: 100 }, label: '{lineNumber}' },
      { filter: { kinds: ['member', 'beam', 'column', 'support'] }, graphic: { outline: true, colour: 'grey' } },
    ],
  });
}
