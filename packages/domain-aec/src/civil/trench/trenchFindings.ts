/** Findings on trenches (FR-S3P-49): cover below the required minimum, and runs / elements listed in `contains` that no longer exist. */

import type { CadDocument } from '@core/model/types';
import { toMetres } from '@core/model/units';
import type { TrenchObject } from '@aec/civil/types';
import { civilObjectsOf, getCivil } from '../model';
import { groundOf, trenchQuantities } from './geometry';
import { missingContained } from './trenchFields';

export interface TrenchFinding {
  readonly code: 'TRN_COVER_LOW' | 'TRN_CONTAINED_MISSING' | 'TRN_GROUND_UNKNOWN' | 'TRN_ABOVE_GROUND';
  readonly trenchId: string;
  readonly objectIds: readonly string[];
  readonly message: string;
}

const text = (doc: CadDocument, value: number): string => `${+toMetres(doc, value).toFixed(3)} m`;

/** The findings of one trench. */
export function trenchFindingsOf(doc: CadDocument, trench: TrenchObject): TrenchFinding[] {
  const found: TrenchFinding[] = [];
  const civil = getCivil(doc);
  const ground = groundOf(civil, trench);
  const quantities = trenchQuantities(trench, ground);
  if (!quantities.groundKnown)
    found.push({
      code: 'TRN_GROUND_UNKNOWN',
      trenchId: trench.id,
      objectIds: [trench.id, ...(trench.surfaceId === undefined ? [] : [trench.surfaceId])],
      message: `${trench.name}: the ground is unknown along its path (the surface ${trench.surfaceId ?? ''} is gone or no longer covers it)`,
    });
  else if (quantities.minDepth <= 0)
    found.push({
      code: 'TRN_ABOVE_GROUND',
      trenchId: trench.id,
      objectIds: [trench.id],
      message: `${trench.name}: the trench bottom is not below the ground along its whole path (least depth ${text(doc, quantities.minDepth)})`,
    });
  if (quantities.minCover !== null && trench.minCover !== undefined && quantities.minCover < trench.minCover - 1e-9)
    found.push({
      code: 'TRN_COVER_LOW',
      trenchId: trench.id,
      objectIds: [trench.id],
      message: `${trench.name}: the cover is ${text(doc, quantities.minCover)} at its shallowest point, below the required ${text(doc, trench.minCover)}`,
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
