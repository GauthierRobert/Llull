/**
 * Multi-station bundle adjustment end to end on the real `llull-compute` through the Node PointCloudPort (plant 10 §13.15, FR-SCN-25): a
 * synthetic closed room scanned from four stations around a loop is imported as four CSV clouds, the pairwise transforms are perturbed with a
 * fixed table, and compute_bundle_registration + apply_registration must close the loop. Skipped with a logged reason without the binary.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { ExecutionContext } from '@core/commands/types';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { createComputeRunner } from '../src/native/computeJob';
import { nativeBinaryPath } from '../src/native/nativeBinary';
import { runScanImport } from '../src/scan/scanImport';
import { DEFAULT_IMPORT_OPTIONS } from '../src/scan/scanStore';
import { createPointCloudPort } from '../src/scan/pointCloudPort';
import { requireTool } from '../../tests/requireTool';

const BINARY = nativeBinaryPath('llull-compute');
if (BINARY === null) console.warn('scanNativeBundle: llull-compute not built (cargo build --release -p llull-compute in solver/): skipped');
const native = it.skipIf(requireTool('native:llull-compute', BINARY !== null));

type Mat = readonly number[];
type Vec = [number, number, number];
const IDENTITY: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const mul = (a: Mat, b: Mat): Mat =>
  Array.from({ length: 16 }, (_, i) => {
    const [r, c] = [Math.floor(i / 4), i % 4];
    return [0, 1, 2, 3].reduce((sum, k) => sum + (a[r * 4 + k] ?? 0) * (b[k * 4 + c] ?? 0), 0);
  });
/** Inverse of a rigid transform. */
const inv = (m: Mat): Mat => {
  const at = (r: number, c: number): number => m[r * 4 + c] ?? 0;
  const t = [at(0, 3), at(1, 3), at(2, 3)];
  const rows = [0, 1, 2].map((r) => [at(0, r), at(1, r), at(2, r), -(at(0, r) * t[0]! + at(1, r) * t[1]! + at(2, r) * t[2]!)]);
  return [...rows.flat(), 0, 0, 0, 1];
};
const apply = (m: Mat, p: Vec): Vec =>
  [0, 1, 2].map((r) => (m[r * 4] ?? 0) * p[0] + (m[r * 4 + 1] ?? 0) * p[1] + (m[r * 4 + 2] ?? 0) * p[2] + (m[r * 4 + 3] ?? 0)) as Vec;
/** Rotation vector (radians) + translation -> rigid transform (Rodrigues). */
function rigid(w: Vec, t: Vec): Mat {
  const angle = Math.hypot(...w) || 1e-12;
  const k = w.map((v) => v / angle) as Vec;
  const [s, c] = [Math.sin(angle), Math.cos(angle)];
  const v = 1 - c;
  return [
    c + k[0] * k[0] * v, k[0] * k[1] * v - k[2] * s, k[0] * k[2] * v + k[1] * s, t[0],
    k[1] * k[0] * v + k[2] * s, c + k[1] * k[1] * v, k[1] * k[2] * v - k[0] * s, t[1],
    k[2] * k[0] * v - k[1] * s, k[2] * k[1] * v + k[0] * s, c + k[2] * k[2] * v, t[2],
    0, 0, 0, 1,
  ]; // prettier-ignore
}
/** Rotation (degrees) and translation (metres) of `found` against `truth`. */
function error(found: Mat, truth: Mat): { deg: number; m: number } {
  const d = mul(inv(truth), found);
  return {
    deg: (Math.acos(Math.min(1, Math.max(-1, ((d[0] ?? 0) + (d[5] ?? 0) + (d[10] ?? 0) - 1) / 2))) * 180) / Math.PI,
    m: Math.hypot(d[3] ?? 0, d[7] ?? 0, d[11] ?? 0),
  };
}

function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}

/** A closed 8 x 6 x 3 m room with a cabinet, a ramp and a column, 4 mm noise. */
function room(): Vec[] {
  const unit = generator(7);
  const parts: [number, (u: number, v: number) => Vec][] = [
    [9000, (u, v) => [u * 8, v * 6, 0]],
    [6000, (u, v) => [u * 8, v * 6, 3]],
    [5000, (u, v) => [u * 8, 0, v * 3]],
    [5000, (u, v) => [u * 8, 6, v * 3]],
    [4000, (u, v) => [0, u * 6, v * 3]],
    [4000, (u, v) => [8, u * 6, v * 3]],
    [2000, (u, v) => [2 + u * 1.2, 1 + v * 0.8, 1.1]],
    [1500, (u, v) => [2 + u * 1.2, 1, v * 1.1]],
    [1500, (u, v) => [2, 1 + u * 0.8, v * 1.1]],
    [3000, (u, v) => [5 + u * 2, 3.5 + v * 1.5, u]],
    [2000, (u, v) => [6 + 0.35 * Math.cos(2 * Math.PI * u), 1.5 + 0.35 * Math.sin(2 * Math.PI * u), v * 3]],
  ];
  return parts.flatMap(([count, surface]) =>
    Array.from({ length: count }, () => surface(unit(), unit()).map((value) => value + 0.004 * (unit() - 0.5)) as Vec),
  );
}

const STATIONS: { position: Vec; yawDeg: number }[] = [
  { position: [1.5, 1.5, 1.2], yawDeg: 0 },
  { position: [6.5, 1.5, 1.2], yawDeg: 70 },
  { position: [6.5, 4.5, 1.2], yawDeg: 150 },
  { position: [1.5, 4.5, 1.2], yawDeg: -100 },
];
const stationPose = (k: number): Mat => {
  const station = STATIONS[k]!;
  return rigid([0.01 * k, -0.005 * k, (station.yawDeg * Math.PI) / 180], station.position);
};
/** Seeded-by-table perturbations of the pairwise transforms: rotation vector (degrees) and translation (metres). */
const PERTURBATION: [Vec, Vec][] = [
  [
    [0.3, -0.2, 0.4],
    [0.02, -0.015, 0.01],
  ],
  [
    [-0.25, 0.3, -0.3],
    [-0.01, 0.025, 0.02],
  ],
  [
    [0.2, 0.25, 0.35],
    [0.025, 0.01, -0.02],
  ],
  [
    [-0.3, -0.25, 0.2],
    [-0.015, -0.02, 0.015],
  ],
];
const LOOP: [number, number][] = [[0, 1], [1, 2], [2, 3], [3, 0]]; // prettier-ignore

let store = '';
let ctx: ExecutionContext;
beforeAll(() => {
  store = mkdtempSync(path.join(tmpdir(), 'llull-scan-bundle-'));
  ctx = { ...defaultContext(), pointClouds: createPointCloudPort({ store, env: process.env, binary: BINARY }) };
});
afterAll(() => rmSync(store, { recursive: true, force: true }));

interface Scene {
  doc: CadDocument;
  ids: string[];
  /** True correction of each station to station 0's frame. */
  truth: Mat[];
  edges: { fixed: string; moving: string; initial: Mat }[];
}

async function scene(): Promise<Scene> {
  const folder = mkdtempSync(path.join(tmpdir(), 'llull-scan-bundle-csv-'));
  try {
    const world = room();
    let doc: CadDocument = { ...createEmptyDocument(), units: 'm' };
    const ids: string[] = [];
    for (const k of [0, 1, 2, 3]) {
      const toLocal = inv(stationPose(k));
      const rows = ['x_m,y_m,z_m'];
      for (const p of world)
        if (Math.hypot(p[0] - STATIONS[k]!.position[0], p[1] - STATIONS[k]!.position[1], p[2] - STATIONS[k]!.position[2]) <= 5.2)
          rows.push(
            apply(toLocal, p)
              .map((value) => value.toFixed(5))
              .join(','),
          );
      const file = path.join(folder, `station${k}.csv`);
      writeFileSync(file, rows.join('\n'));
      const imported = await runScanImport(
        { path: file, options: DEFAULT_IMPORT_OPTIONS },
        { runner: createComputeRunner(process.env, BINARY), store, env: process.env },
      );
      if (!imported.ok) throw new Error(`${imported.code}: ${imported.message}`);
      const attached = execute(doc, 'attach_point_cloud', { assetKey: imported.assetKey }, ctx);
      doc = attached.document;
      ids.push(attached.affected[0] ?? '');
    }
    const first = inv(stationPose(0));
    const truth = [0, 1, 2, 3].map((k) => mul(first, stationPose(k)));
    const edges = LOOP.map(([a, b], index) => {
      const [w, t] = PERTURBATION[index]!;
      const noise = rigid(w.map((v) => (v * Math.PI) / 180) as Vec, t);
      return { fixed: ids[a]!, moving: ids[b]!, initial: mul(mul(inv(truth[a]!), truth[b]!), noise) };
    });
    return { doc, ids, truth, edges };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

describe('bundle registration on llull-compute (FR-SCN-25)', () => {
  native('closes a four-station loop that pairwise chaining leaves open, and the records apply', async () => {
    const { doc, ids, truth, edges } = await scene();
    const result = execute(doc, 'compute_bundle_registration', { edges }, ctx);
    expect(result.rejected, result.summary).toBeUndefined();
    expect(result.document).toBe(doc);
    const data = result.data as {
      records: { moving: string; method: string }[];
      cycles: { misclosureRotationDeg: number; misclosureTranslation: number; closingEdgeRmsBefore: number; closingEdgeRmsAfter: number }[];
      rms: { before: number; after: number };
    };
    expect(data.records.map((r) => [r.moving, r.method])).toEqual(ids.slice(1).map((id) => [id, 'bundle']));
    // chaining the supplied pairwise transforms 0 -> 1 -> 2 -> 3
    const chained = error(mul(mul(edges[0]!.initial, edges[1]!.initial), edges[2]!.initial), truth[3]!);
    const [cycle] = data.cycles;
    expect(data.cycles).toHaveLength(1);
    expect(cycle?.misclosureTranslation).toBeGreaterThan(0.03);
    expect(cycle?.closingEdgeRmsAfter).toBeLessThan(0.01);
    expect(cycle?.closingEdgeRmsAfter).toBeLessThan((cycle?.closingEdgeRmsBefore ?? 0) / 5);
    expect(data.rms.after).toBeLessThan(data.rms.before / 5);
    let current = doc;
    for (const record of data.records) {
      const applied = execute(current, 'apply_registration', { record });
      expect(applied.rejected, applied.summary).toBeUndefined();
      current = applied.document;
    }
    const bundle = [1, 2, 3].map((k) => error(current.scan?.clouds[ids[k]!]?.transform ?? [], truth[k]!));
    const worstMetres = Math.max(...bundle.map((e) => e.m));
    const worstDegrees = Math.max(...bundle.map((e) => e.deg));
    console.warn(
      `bundle: chained station 3 ${chained.deg.toFixed(3)} deg ${chained.m.toFixed(4)} m, misclosure ${cycle?.misclosureRotationDeg.toFixed(3)} deg ${cycle?.misclosureTranslation.toFixed(4)} m; ` +
        `bundle worst pose error ${worstDegrees.toFixed(4)} deg ${worstMetres.toFixed(5)} m`,
    );
    expect(worstMetres).toBeLessThan(0.005);
    expect(worstDegrees).toBeLessThan(0.05);
    expect(worstMetres).toBeLessThan(chained.m / 5);
    expect(current.scan?.clouds[ids[0]!]?.transform).toEqual(IDENTITY);
    const again = execute(doc, 'compute_bundle_registration', { edges }, ctx).data as typeof data;
    expect(again.records).toEqual(data.records);
  });

  native('refuses a disconnected edge graph and a start without overlap by name, document unchanged', async () => {
    const { doc, ids, edges } = await scene();
    const split = execute(doc, 'compute_bundle_registration', { edges: [edges[0]!, { fixed: ids[2]!, moving: ids[3]! }] }, ctx);
    expect(split.error?.code, split.summary).toBe('SCN_REG_BUNDLE_DISCONNECTED');
    const far = execute(
      doc,
      'compute_bundle_registration',
      { edges: edges.map((e, i) => (i === 0 ? { ...e, initial: rigid([0, 0, 0], [500, 0, 0]) } : e)) },
      ctx,
    );
    expect(far.error?.code, far.summary).toBe('SCN_REG_BUNDLE_NO_OVERLAP');
    for (const refused of [split, far]) expect(refused.document).toBe(doc);
  });
});
