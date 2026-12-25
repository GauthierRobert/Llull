/** Stored densities are grams per (document unit)³: the physical value must survive a change of the document unit. */

import { powInt } from '../lib/powInt';
import type { CadDocument, DocumentUnit } from './types';
import { MM_PER_UNIT } from './units';

type DensityFields = Pick<CadDocument, 'materials' | 'composites'>;

function densityIn(density: number, from: DocumentUnit, to: DocumentUnit): number {
  const [source, target] = [MM_PER_UNIT[from], MM_PER_UNIT[to]];
  return target >= source ? density * powInt(target / source, 3) : density / powInt(source / target, 3);
}

/** The materials and laminae of `doc` with every density restated per `to`³ instead of per `from`³; `count` = densities restated. */
export function densitiesInUnit(
  doc: Partial<DensityFields>,
  from: DocumentUnit,
  to: DocumentUnit,
): { readonly fields: Partial<DensityFields>; readonly count: number } {
  let count = 0;
  const restated = <T extends { readonly density?: number }>(records: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(
      Object.entries(records).map(([name, record]) => {
        if (record.density === undefined || record.density === 0) return [name, record];
        count += 1;
        return [name, { ...record, density: densityIn(record.density, from, to) }];
      }),
    );
  if (from === to) return { fields: {}, count };
  const fields: Partial<DensityFields> = {
    ...(doc.materials === undefined ? {} : { materials: restated(doc.materials) }),
    ...(doc.composites === undefined ? {} : { composites: { ...doc.composites, materials: restated(doc.composites.materials) } }),
  };
  return { fields, count };
}
