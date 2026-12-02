/** Findings on trenches (FR-S3P-49): cover below the required minimum, and runs / elements listed in `contains` that no longer exist. */

import type { CadDocument } from '@core/model/types';
import { toMetres } from '@core/model/units';
import { minOf } from '@lib/arrayExtrema';
import type { TrenchObject } from '@aec/civil/types';
import { civilObjectsOf, getCivil } from '../model';
import { trenchQuantities } from './geometry';
import { missingContained } from './trenchFields';

export interface TrenchFinding {
  readonly code: 'TRN_COVER_LOW' | 'TRN_CONTAINED_MISSING';
  readonly trenchId: string;
  readonly objectIds: readonly string[];
  readonly message: string;
}

const text = (doc: CadDocument, value: number): string => `${+toMetres(doc, value).toFixed(3)} m`;

/** The findings of one trench. */
export function trenchFindingsOf(doc: CadDocument, trench: TrenchObject): TrenchFinding[] {
  const found: TrenchFinding[] = [];
  const quantities = trenchQuantities(trench);
  const covers = [quantities.startCover, quantities.endCover].filter((cover): cover is number => cover !== null);
  const least = covers.length === 0 ? null : minOf(covers);
  if (least !== null && trench.minCover !== undefined && least < trench.minCover - 1e-9)
    found.push({
      code: 'TRN_COVER_LOW',
      trenchId: trench.id,
      objectIds: [trench.id],
      message: `${trench.name}: the cover is ${text(doc, least)} at its shallowest end, below the required ${text(doc, trench.minCover)}`,
    });
  const missing = missingContained(doc, trench.contains ?? []);
  if (missing.length > 0)
    found.push({
      code: 'TRN_CONTAINED_MISSING',
      trenchId: trench.id,
      objectIds: [trench.id, ...missing],
      message: `${trench.name} lists ${missing.join(', ')}, which no longer exist${missing.length === 1 ? 's' : ''}`,
    });
  return found;
}

/** The findings of every trench, in model order. */
export const trenchFindings = (doc: CadDocument): TrenchFinding[] =>
  civilObjectsOf(getCivil(doc), 'trench').flatMap((trench) => trenchFindingsOf(doc, trench));
