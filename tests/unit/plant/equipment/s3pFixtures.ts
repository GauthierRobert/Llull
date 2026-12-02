/** Fixtures of the S3P-M8 equipment tests: a document with the plan's pump P-101 and its foundation, steps through `execute`. */

import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';

/** `doc` after `name` with `params`; throws when the command is refused (a fixture must be valid). */
export function step(doc: CadDocument, name: string, params: Record<string, unknown>): CadDocument {
  const result = execute(doc, name, params);
  if (result.rejected === true || result.document === doc) throw new Error(`${name}: ${result.summary}`);
  return result.document;
}

/** The pump of SC-S3P-04: 1200 x 600 x 800 at the origin, 650 kg. */
export const pumpDoc = (): CadDocument =>
  step(createEmptyDocument(), 'add_equipment', {
    name: 'Centrifugal pump',
    mark: 'P-101',
    location: [0, 0],
    size: [1200, 600, 800],
    weight: 650,
  });

export const PLAN_FOUNDATION = { equipment: 'P-101', type: 'block', edgeMm: 150, heightMm: 600, boltInsetMm: 75, rotating: true } as const;

/** The pump with the plan's block foundation. */
export const foundedPumpDoc = (): CadDocument => step(pumpDoc(), 'add_equipment_foundation', { ...PLAN_FOUNDATION });

/** A JSON answer read by key in tests (no `any`): every level indexes to another level. */
export interface Loose {
  readonly [key: string]: Loose;
}

/** The value at `path` (`a.b[2].c`) of a JSON answer, undefined when a step is missing. */
export function at(root: unknown, path: string): unknown {
  let value = root;
  for (const key of path.split(/\.|\[(\d+)\]/).filter((part) => part !== undefined && part !== '')) {
    if (value === null || value === undefined) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}
