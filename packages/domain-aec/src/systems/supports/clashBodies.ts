/** Clash bodies of resolved supports: the pipe part, rod / leg and structure part as vertical boxes (kind `solid`, group = support id), connected to their pipe run and steel member. */

import { own } from '../shared/own';
import type { CadDocument } from '@core/model/types';
import type { ExternalBody } from '../../industrial/clash/clashSources';
import { collectSteelBars } from '../../industrial/steelDesign/steelMemberBars';
import { supportStack } from './entities';
import { designedBoxes } from './designed/bodies';
import { resolveDesigned } from './designed/resolve';
import { getSupports, supportCount, type DesignedSupport, type PlacedSupport, type PlacedTrapeze } from './model';
import { resolveSupport } from './resolve';
import { resolveTrapeze, type ResolvedTrapeze } from './resolveTrapeze';
import { rodStack, strutEnds } from './trapezeBodies';

/** Display rod / leg section used as its clash section, mm. */
const CONNECTOR_MM = 20;

/** Display strut width as its clash section, mm. */
const STRUT_WIDTH_MM = 41;

/** The strut and the two rods / posts of a trapeze as boxes (group = trapeze id), connected to its runs and to the steel the rods bear on. */
function trapezeBoxes(resolved: ResolvedTrapeze): ExternalBody[] {
  const id = resolved.trapeze.id;
  const [start, end] = strutEnds(resolved);
  const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
  const connectedTo = [
    ...resolved.trapeze.services.map((service) => service.runId),
    ...resolved.rods.flatMap((rod) => (rod.bearing.memberId === undefined ? [] : [rod.bearing.memberId])),
  ];
  const strut: ExternalBody = {
    id: `${id}/strut`,
    kind: 'solid',
    group: id,
    connectedTo,
    box: {
      center: [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2, start[2]],
      axes: [
        [resolved.axis[0], resolved.axis[1], 0],
        [-resolved.axis[1], resolved.axis[0], 0],
        [0, 0, 1],
      ],
      half: [length / 2, STRUT_WIDTH_MM / 2, (resolved.topMm - resolved.bottomMm) / 2],
    },
  };
  const rods = ([0, 1] as const).flatMap((side): ExternalBody[] => {
    const [z0, z1] = rodStack(resolved, side).connector;
    const xy = resolved.rods[side].xy;
    return z1 > z0
      ? [
          {
            id: `${id}/rod-${side}`,
            kind: 'solid',
            group: id,
            connectedTo,
            box: {
              center: [xy[0], xy[1], (z0 + z1) / 2],
              axes: [
                [1, 0, 0],
                [0, 1, 0],
                [0, 0, 1],
              ],
              half: [CONNECTOR_MM / 2, CONNECTOR_MM / 2, (z1 - z0) / 2],
            },
          },
        ]
      : [];
  });
  return [strut, ...rods];
}

export function supportClashBodies(doc: CadDocument): readonly ExternalBody[] {
  const supports = getSupports(doc);
  if (supportCount(supports) === 0 || doc.units !== 'mm') return [];
  const bars = collectSteelBars(doc);
  const trapezes = supports.trapezeOrder.flatMap((id) => {
    const item = resolveTrapeze(doc, own(supports.trapezes, id) as PlacedTrapeze, bars);
    return item.ok ? trapezeBoxes(item) : [];
  });
  const designed = supports.designedOrder.flatMap((id) => {
    const item = resolveDesigned(doc, own(supports.designed, id) as DesignedSupport);
    return item.ok ? designedBoxes(item) : [];
  });
  return [...singles(doc, bars), ...trapezes, ...designed];
}

function singles(doc: CadDocument, bars: ReturnType<typeof collectSteelBars>): ExternalBody[] {
  const supports = getSupports(doc);
  return supports.supportOrder.flatMap((id) => {
    const item = resolveSupport(doc, own(supports.supports, id) as PlacedSupport, bars);
    if (!item.ok) return [];
    const stack = supportStack(item);
    const [x, y] = [item.pipe.point[0], item.pipe.point[1]];
    const half = item.pipe.odMm / 2 + item.pipe.insulationMm;
    const connectedTo = item.bearing.memberId === undefined ? [item.support.runId] : [item.support.runId, item.bearing.memberId];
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
