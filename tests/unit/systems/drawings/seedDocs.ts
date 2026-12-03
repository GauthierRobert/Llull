/** A document with a drawings slice for the plugin-slice fuzz seed (`tests/helpers/pluginSliceSeeds.ts`). */

import type { CadDocument } from '@core/model/types';
import { apply } from '../../../helpers/commandAssertions';
import { scene } from './fixtures';

/** The drawings scene with a label rule, a view style, a volume drawing with a key plan and a drawing of a pump. */
export function drawingsDoc(): CadDocument {
  let doc = apply(scene(), 'define_label_rule', { id: 'who', template: '{tag}' });
  doc = apply(doc, 'define_view_style', {
    id: 'equip',
    rules: [
      {
        filter: { kinds: ['equipment'] },
        graphic: { outline: true },
        label: ['who', '{name}'],
        dimension: { to: 'grid', elevations: true },
      },
    ],
  });
  doc = apply(doc, 'create_volume_drawings', { volume: ['AREA-A', 'AREA-B'], viewStyle: 'equip', reports: ['bom'] });
  doc = apply(doc, 'add_key_plan', { drawingId: 'AREA-A plan', volumes: ['AREA-A', 'AREA-B'] });
  return apply(doc, 'create_drawings_by_query', { query: { kind: 'equipment', properties: { tag: 'P-101' } }, viewStyle: 'equip' });
}
