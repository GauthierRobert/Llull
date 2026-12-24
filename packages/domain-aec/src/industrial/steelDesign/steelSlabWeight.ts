/**
 * Own weight of a floor slab for the steel load path: the sum over its layers (or the whole thickness) of thickness x unit weight. Unit weight of a layer: the density of the document material of that
 * name, else by name EN 1991-1-1 Tables A.1 / A.2 / A.4: reinforced concrete 25, cement mortar or screed 23, steel 78.5 kN/m3. A grating is `floorDeadLoad` (its bar outline is no solid plate).
 * @failure a layer of another material -> 0 for that layer, named in `unknown`
 */

import type { CadDocument } from '@core/model/types';
import { resolveDensity } from '@core/geometry/resolveDensity';
import type { SlabElement } from '../../building/types';
import { GRAVITY } from '../../shared/numeric';

export const REINFORCED_CONCRETE_KN_M3 = 25;

const UNIT_WEIGHTS: ReadonlyArray<readonly [RegExp, number]> = [
  [/grating/i, 0],
  [/screed|mortar/i, 23],
  [/concrete|\bL?C\d{2}\/\d{2}\b/i, REINFORCED_CONCRETE_KN_M3],
  [/steel|\bS(235|275|355|420|460)/i, 78.5],
];

function unitWeight(doc: Pick<CadDocument, 'units' | 'materials'>, material: string): number | undefined {
  const density = resolveDensity(doc, material);
  if (density?.available === true && density.kgPerM3 > 0) return (density.kgPerM3 * GRAVITY) / 1000;
  return UNIT_WEIGHTS.find(([name]) => name.test(material))?.[1];
}

export function slabOwnWeight(
  doc: Pick<CadDocument, 'units' | 'materials'>,
  slab: Pick<SlabElement, 'thickness' | 'material' | 'layers'>,
  toMm: (value: number) => number,
): { readonly knM2: number; readonly unknown: readonly string[] } {
  const unknown: string[] = [];
  let knM2 = 0;
  for (const layer of slab.layers ?? [slab]) {
    const weight = unitWeight(doc, layer.material);
    if (weight === undefined) unknown.push(layer.material);
    else knM2 += (weight * toMm(layer.thickness)) / 1000;
  }
  return { knM2, unknown };
}
