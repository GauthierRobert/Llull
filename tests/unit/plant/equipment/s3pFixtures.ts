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

/** An air cooler, a skid carrying a pump and a motor, and equipment from a shape with ports of every discipline (the `plant-equipment` slice seed). */
export function assemblyDoc(): CadDocument {
  let doc = createEmptyDocument();
  doc = step(doc, 'add_air_cooler', {
    tag: 'E-1',
    location: [0, 12000],
    bays: 2,
    tubeLengthMm: 9000,
    bundleWidthMm: 3000,
    fansPerBay: 2,
    fanDiameterMm: 3600,
    elevationMm: 8000,
    headers: { inletDn: 200, outletDn: 150 },
    weightKg: 40000,
  });
  doc = step(doc, 'add_equipment', { name: 'Pump', mark: 'P-1', location: [0, 0], size: [1200, 600, 800], weight: 650 });
  doc = step(doc, 'add_equipment', { name: 'Motor', mark: 'M-1', location: [1500, 0], size: [800, 600, 700], weight: 400 });
  doc = step(doc, 'add_skid', { tag: 'SK-1', children: ['P-1', 'M-1'], weightKg: 800 });
  doc = step(doc, 'add_designed_equipment', {
    tag: 'D-1',
    location: [0, 30000],
    parts: [
      { shape: 'cylinder', position: [0, 0, 1000], diameterMm: 1000, heightMm: 2000 },
      { shape: 'dish', position: [0, 0, 2000], diameterMm: 1000, depthMm: 250 },
      { shape: 'cone', position: [0, 0, 0], bottomDiameterMm: 1400, topDiameterMm: 1000, heightMm: 300, rotationDeg: [0, 0, 45] },
    ],
    ports: [{ mark: 'N1', discipline: 'piping', position: [500, 0, 1000], direction: [1, 0, 0], size: { dn: 100 } }],
  });
  doc = step(doc, 'add_box', { size: [1000, 1000, 1000], position: [20000, 0, 0] });
  const shape = doc.order[doc.order.length - 1] as string;
  return step(doc, 'add_equipment_from_shape', {
    tag: 'V-9',
    shape,
    ports: [
      { mark: 'N1', discipline: 'piping', position: [0, 0, 1000], direction: [0, 0, 1], size: { dn: 100 } },
      {
        mark: 'F1',
        discipline: 'foundation',
        position: [0, 0, 0],
        direction: [0, 0, -1],
        boltHoles: [
          [-400, -400],
          [400, 400],
        ],
      },
    ],
  });
}

/** Two blocks A-1 and B-1 with B-1 placed 3000 mm in +X of A-1 (the `equipmentPlacement` slice seed). */
export function placementDoc(): CadDocument {
  let doc = createEmptyDocument();
  doc = step(doc, 'add_equipment', { name: 'A', mark: 'A-1', location: [0, 0], size: [1000, 800, 900], weight: 500 });
  doc = step(doc, 'add_equipment', { name: 'B', mark: 'B-1', location: [9000, 9000], size: [1000, 800, 900], weight: 500 });
  return step(doc, 'place_equipment_relative', { equipment: 'B-1', reference: { equipment: 'A-1' }, offsetMm: [3000, 0] });
}
