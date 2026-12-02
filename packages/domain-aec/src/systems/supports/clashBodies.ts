/** Clash bodies of resolved supports: the pipe part, rod / leg and structure part as vertical boxes (kind `solid`, group = support id), connected to their pipe run and steel member. */

import { own } from '../shared/own';
import type { CadDocument } from '@core/model/types';
import type { ExternalBody } from '../../industrial/clash/clashSources';
import { collectSteelBars } from '../../industrial/steelDesign/steelMemberBars';
import { supportStack } from './entities';
import { getSupports, type PlacedSupport } from './model';
import { resolveSupport } from './resolve';

/** Display rod / leg section used as its clash section, mm. */
const CONNECTOR_MM = 20;

export function supportClashBodies(doc: CadDocument): readonly ExternalBody[] {
  const supports = getSupports(doc);
  if (supports.supportOrder.length === 0 || doc.units !== 'mm') return [];
  const bars = collectSteelBars(doc);
  return supports.supportOrder.flatMap((id) => {
    const item = resolveSupport(doc, own(supports.supports, id) as PlacedSupport, bars);
    if (!item.ok) return [];
    const stack = supportStack(item);
    const [x, y] = [item.pipe.point[0], item.pipe.point[1]];
    const half = item.pipe.odMm / 2 + item.pipe.insulationMm;
    const connectedTo = [item.support.runId, item.bearing.memberId];
    const box = (name: string, [z0, z1]: [number, number], size: number): ExternalBody[] =>
      z1 > z0
        ? [
            {
              id: `${id}/${name}`,
              kind: 'solid',
              group: id,
              connectedTo,
              box: {
                center: [x, y, (z0 + z1) / 2],
                axes: [
                  [1, 0, 0],
                  [0, 1, 0],
                  [0, 0, 1],
                ],
                half: [size, size, (z1 - z0) / 2],
              },
            },
          ]
        : [];
    return [
      ...box('pipe-part', stack.pipe, half),
      ...box('connector', stack.connector, CONNECTOR_MM / 2),
      ...box('structure-part', stack.structure, half),
    ];
  });
}
