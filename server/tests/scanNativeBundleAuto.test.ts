/**
 * Automatic bundle edges end to end on the real `llull-compute` through the Node PointCloudPort (plant 10 §13.16): four stations of an
 * asymmetric corner room, each in its own far-off frame and cropped to its own window, imported as CSV (5-decimal rounding), registered with
 * `compute_bundle_registration` stations + edges "auto" and no edge input at all. Skipped with a logged reason without the binary.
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
if (BINARY === null)
  console.warn('scanNativeBundleAuto: llull-compute not built (cargo build --release -p llull-compute in solver/): skipped');
const native = it.skipIf(requireTool('native:llull-compute', BINARY !== null));

type Mat = readonly number[];
type Vec = [number, number, number];

const mul = (a: Mat, b: Mat): Mat =>
  Array.from({ length: 16 }, (_, i) => {
    const [r, c] = [Math.floor(i / 4), i % 4];
    return [0, 1, 2, 3].reduce((sum, k) => sum + (a[r * 4 + k] ?? 0) * (b[k * 4 + c] ?? 0), 0);
  });
const inv = (m: Mat): Mat => {
  const at = (r: number, c: number): number => m[r * 4 + c] ?? 0;
  const t = [at(0, 3), at(1, 3), at(2, 3)];
  const rows = [0, 1, 2].map((r) => [at(0, r), at(1, r), at(2, r), -(at(0, r) * t[0]! + at(1, r) * t[1]! + at(2, r) * t[2]!)]);
  return [...rows.flat(), 0, 0, 0, 1];
};
const apply = (m: Mat, p: Vec): Vec =>
  [0, 1, 2].map((r) => (m[r * 4] ?? 0) * p[0] + (m[r * 4 + 1] ?? 0) * p[1] + (m[r * 4 + 2] ?? 0) * p[2] + (m[r * 4 + 3] ?? 0)) as Vec;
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

/** An asymmetric 6 x 4 x 2.5 m corner room (floor, two walls, a box, a ramp, a column, a slab), 2 mm noise; `seed` makes another sampling. */
function cornerRoom(seed: number): Vec[] {
  const unit = generator(seed);
  const parts: [number, (u: number, v: number) => Vec][] = [
    [9000, (u, v) => [u * 6, v * 4, 0]],
    [6000, (u, v) => [u * 6, 0, v * 2.5]],
    [3000, (u, v) => [0, u * 4, v * 2.5]],
    [3000, (u, v) => [2 + u, 1 + v * 1.5, 0.8]],
    [3000, (u, v) => [4 + u * 1.5, 2 + v, 0.1 + u * 1.2]],
    [2000, (u, v) => [2 + u, 1, v * 0.8]],
    [2500, (u, v) => [1 + 0.3 * Math.cos(2 * Math.PI * u), 3 + 0.3 * Math.sin(2 * Math.PI * u), v * 2.2]],
    [1500, (u, v) => [4.8 + u * 0.15, 3.2 + v * 0.7, 0.05 + u * 0.1]],
    [2000, (u, v) => [5.5 + u * 0.5, 0.2 + v * 0.5, 0.05 * u]],
  ];
  return parts.flatMap(([count, surface]) =>
    Array.from({ length: count }, () => surface(unit(), unit()).map((value) => value + 0.002 * (unit() - 0.5)) as Vec),
  );
}

/** What each station sees: x0, x1, y0, y1 of the room; any two share at least half of it. */
const WINDOWS: [number, number, number, number][] = [
  [0, 6, 0, 4],
  [0, 4.5, 0, 4],
  [1.5, 6, 0, 4],
  [0, 6, 0, 3],
];
/** The frame of each station in the room (rotation vector in degrees, translation in metres): up to 60 degrees and 4 m off the room frame. */
const POSES: [Vec, Vec][] = [
  [
    [12, -20, 35],
    [2.1, -1.4, 0.6],
  ],
  [
    [-30, 15, 50],
    [-3.2, 2.5, -1.1],
  ],
  [
    [22, 35, -28],
    [3.6, 1.2, 0.9],
  ],
  [
    [-10, -25, 60],
    [-1.5, -3.4, -0.7],
  ],
];
const stationPose = (k: number): Mat => rigid(POSES[k]![0].map((v) => (v * Math.PI) / 180) as Vec, POSES[k]![1]);

let store = '';
let ctx: ExecutionContext;
beforeAll(() => {
  store = mkdtempSync(path.join(tmpdir(), 'llull-scan-bundle-auto-'));
  ctx = { ...defaultContext(), pointClouds: createPointCloudPort({ store, env: process.env, binary: BINARY }) };
});
afterAll(() => rmSync(store, { recursive: true, force: true }));

async function scene(): Promise<{ doc: CadDocument; ids: string[]; truth: Mat[] }> {
  const folder = mkdtempSync(path.join(tmpdir(), 'llull-scan-bundle-auto-csv-'));
  try {
    let doc: CadDocument = { ...createEmptyDocument(), units: 'm' };
    const ids: string[] = [];
    for (const k of [0, 1, 2, 3]) {
      const [x0, x1, y0, y1] = WINDOWS[k]!;
      const toLocal = inv(stationPose(k));
      const rows = ['x_m,y_m,z_m'];
      for (const p of cornerRoom(k + 1))
        if (p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1)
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
    return { doc, ids, truth: [0, 1, 2, 3].map((k) => mul(first, stationPose(k))) };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

interface Pair {
  fixed: string;
  moving: string;
  verdict: string;
  overlap: number | null;
}
interface Data {
  records: { moving: string; method: string; status: string }[];
  edges: { fixed: string; moving: string }[];
  discovery: { tested: number; edges: Pair[]; dropped: Pair[]; bridges: { verified: boolean }[] };
  rms: { before: number; after: number };
}

describe('automatic bundle edges on llull-compute (FR-SCN-25)', () => {
  native('finds the edges of four far-off stations itself and the records place them on the truth', async () => {
    const { doc, ids, truth } = await scene();
    const result = execute(doc, 'compute_bundle_registration', { stations: ids, ransacIterations: 3000 }, ctx);
    expect(result.rejected, result.summary).toBeUndefined();
    expect(result.document).toBe(doc);
    const data = result.data as Data;
    expect(data.discovery.tested).toBe(6);
    expect(data.discovery.edges.length).toBe(data.edges.length);
    expect(data.discovery.edges.every((p) => p.verdict === 'kept')).toBe(true);
    // 6 of 6 pairs kept over 4 stations: every edge lies on a cycle, so no bridge is reported
    expect(data.discovery.bridges).toEqual([]);
    expect(data.records.map((r) => [r.moving, r.method, r.status])).toEqual(ids.slice(1).map((id) => [id, 'bundle', 'computed']));
    let current = doc;
    for (const record of data.records) {
      const applied = execute(current, 'apply_registration', { record });
      expect(applied.rejected, applied.summary).toBeUndefined();
      current = applied.document;
    }
    const errors = [1, 2, 3].map((k) => error(current.scan?.clouds[ids[k]!]?.transform ?? [], truth[k]!));
    console.warn(
      `auto bundle: ${data.discovery.edges.length} of ${data.discovery.tested} pairs kept, dropped ${data.discovery.dropped.map((p) => p.verdict).join(', ') || 'none'}; ` +
        `worst pose error ${Math.max(...errors.map((e) => e.deg)).toFixed(4)} deg ${Math.max(...errors.map((e) => e.m)).toFixed(5)} m; rms ${data.rms.before.toFixed(4)} -> ${data.rms.after.toFixed(4)}`,
    );
    expect(Math.max(...errors.map((e) => e.m))).toBeLessThan(0.005);
    expect(Math.max(...errors.map((e) => e.deg))).toBeLessThan(0.05);
    const again = execute(doc, 'compute_bundle_registration', { stations: ids, ransacIterations: 3000 }, ctx).data as Data;
    expect(again.records).toEqual(data.records);
    expect(again.discovery).toEqual(data.discovery);
  });

  native(
    'refuses a graph the candidate cap leaves disconnected and a sample budget over the bound, by name, document unchanged',
    async () => {
      const { doc, ids } = await scene();
      // a candidate cap of one pair can never connect four stations
      const capped = execute(doc, 'compute_bundle_registration', { stations: ids, maxCandidatePairs: 1, ransacIterations: 1000 }, ctx);
      expect(capped.error?.code, capped.summary).toBe('SCN_REG_BUNDLE_DISCONNECTED');
      expect(capped.summary).toContain('separate groups');
      const huge = execute(doc, 'compute_bundle_registration', { stations: ids, ransacIterations: 1000000 }, ctx);
      expect(huge.error?.code, huge.summary).toBe('SCN_REG_BUNDLE_LIMIT');
      for (const refused of [capped, huge]) expect(refused.document).toBe(doc);
    },
  );
});
