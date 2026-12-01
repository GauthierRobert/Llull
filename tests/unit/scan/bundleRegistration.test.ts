/**
 * compute_bundle_registration (plant 10 §13.15, FR-SCN-25): the plugin's op building (stations, edges, initial transforms in document metres),
 * records, gates, refusals and purity, on a port whose native answer is scripted (the numerics: llull-cloud tests/bundle.rs, and end to end
 * in server/tests/scanNativeBundle.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { CloudOp, CloudOpResult } from '@core/model/pointCloud';
import type { ExecutionContext } from '@core/commands/types';
import { defaultContext } from '@core/commands/context';
import { expectPure } from '../../helpers/expectNoOp';
import { fixturePort, KEY_A, KEY_B, opOk } from './fixturePort';

const KEY_C = 'c'.repeat(64);
const shift = (x: number): number[] => [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const IDENTITY = shift(0);

/** The native answer for 3 stations (gauge 0): station 1 moved by 0.5 m, station 2 by -0.25 m in x. */
const bundleAnswer =
  (extra: Record<string, unknown> = {}) =>
  (op: CloudOp): CloudOpResult =>
    op.kind === 'register_bundle'
      ? opOk({
          poses: [IDENTITY, shift(0.5), shift(-0.25)],
          fixed: 0,
          edges: [
            { a: 0, b: 1, pairs: 900, overlap: 0.5, rmsBefore: 0.03, rmsAfter: 0.002 },
            { a: 1, b: 2, pairs: 800, overlap: 0.6, rmsBefore: 0.02, rmsAfter: 0.0015 },
            { a: 2, b: 0, pairs: 700, overlap: 0.7, rmsBefore: 0.08, rmsAfter: 0.001 },
          ],
          cycles: [
            {
              stations: [2, 0, 1],
              closingEdge: 2,
              rotationDegBefore: 1.5,
              translationMBefore: 0.15,
              closingRmsBefore: 0.08,
              closingRmsAfter: 0.001,
            },
          ],
          iterations: 7,
          converged: true,
          voxel: 0.08,
          rmsBefore: 0.04,
          rmsAfter: 0.0016,
          stationPoints: [100, 100, 100],
          stationSpacing: [0.05, 0.05, 0.05],
          weakStations: [],
          ...extra,
        })
      : opOk({});

function scripted(answer: (op: CloudOp) => CloudOpResult): { ctx: ExecutionContext; ops: CloudOp[] } {
  const port = fixturePort(
    [KEY_A, KEY_B, KEY_C].map((key) => ({ key, points: [[0, 0, 0]] })),
    answer,
  );
  return { ctx: { ...defaultContext(), pointClouds: port }, ops: port.ops };
}

/** Three clouds: s0 at identity, s1 2 m and s2 5 m off in x (metres document). */
function threeStations(ctx: ExecutionContext, units: 'm' | 'mm' = 'm'): { doc: CadDocument; ids: string[] } {
  const start: CadDocument = { ...createEmptyDocument(), units };
  const a = execute(start, 'attach_point_cloud', { assetKey: KEY_A }, ctx);
  const b = execute(a.document, 'attach_point_cloud', { assetKey: KEY_B, transform: shift(2) }, ctx);
  const c = execute(b.document, 'attach_point_cloud', { assetKey: KEY_C, transform: shift(5) }, ctx);
  return { doc: c.document, ids: [a, b, c].map((r) => r.affected[0] ?? '') };
}

const loop = (ids: string[]): { fixed: string; moving: string; initial?: number[] }[] => [
  { fixed: ids[0] ?? '', moving: ids[1] ?? '', initial: shift(-4) },
  { fixed: ids[1] ?? '', moving: ids[2] ?? '' },
  { fixed: ids[2] ?? '', moving: ids[0] ?? '' },
];

type Data = {
  records: {
    fixed: string;
    moving: string;
    method: string;
    status: string;
    transform: number[];
    quality: { rms: number; converged: boolean };
  }[];
  cycles: { stations: string[]; misclosureTranslation: number; closingEdgeRmsAfter: number }[];
  edges: { fixed: string; moving: string; rmsAfter: number }[];
  rms: { before: number; after: number };
  fixed: string;
  warnings: unknown[];
};

describe('compute_bundle_registration', () => {
  it('runs the native bundle in document metres and returns one record per non-fixed station', () => {
    const { ctx, ops } = scripted(bundleAnswer());
    const { doc, ids } = threeStations(ctx);
    const result = execute(
      doc,
      'compute_bundle_registration',
      { edges: loop(ids), voxelSize: 0.1, maxPointsPerStation: 5000, maxIterations: 12 },
      ctx,
    );
    expect(result.rejected, result.summary).toBeUndefined();
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    expect(ops).toHaveLength(1);
    const op = ops[0];
    expect(op?.kind).toBe('register_bundle');
    expect(op?.params).toMatchObject({ fixed: 0, voxelSize: 0.1, maxPointsPerStation: 5000, maxIterations: 12 });
    const sent = op?.params['edges'] as { a: number; b: number; initial?: number[] }[];
    expect(sent.map((e) => [e.a, e.b])).toEqual([
      [0, 1],
      [1, 2],
      [2, 0],
    ]);
    // initial: F . record . M^-1 = shift(-4) . shift(-2): translation -6 in the document frame
    expect(sent[0]?.initial?.[3]).toBeCloseTo(-6, 12);
    expect(sent[1]?.initial).toBeUndefined();
    const data = result.data as Data;
    expect(data.fixed).toBe(ids[0]);
    expect(data.records.map((r) => [r.fixed, r.moving, r.method, r.status])).toEqual([
      [ids[0], ids[1], 'bundle', 'computed'],
      [ids[0], ids[2], 'bundle', 'computed'],
    ]);
    // record = F^-1 . pose . M: shift(0.5) . shift(2) and shift(-0.25) . shift(5)
    expect(data.records[0]?.transform[3]).toBeCloseTo(2.5, 12);
    expect(data.records[1]?.transform[3]).toBeCloseTo(4.75, 12);
    expect(data.records[0]?.quality.rms).toBeCloseTo(Math.sqrt((0.002 ** 2 + 0.0015 ** 2) / 2), 12);
    expect(data.cycles[0]).toMatchObject({ stations: [ids[2], ids[0], ids[1]], misclosureTranslation: 0.15, closingEdgeRmsAfter: 0.001 });
    expect(data.edges).toHaveLength(3);
    expect(data.rms).toEqual({ before: 0.04, after: 0.0016 });
    expect(result.summary).toContain('3 stations');
  });

  it('records apply with apply_registration and place every station onto the fixed one', () => {
    const { ctx } = scripted(bundleAnswer());
    const { doc, ids } = threeStations(ctx);
    const data = execute(doc, 'compute_bundle_registration', { edges: loop(ids) }, ctx).data as Data;
    let current = doc;
    for (const record of data.records) {
      const applied = execute(current, 'apply_registration', { record });
      expect(applied.rejected, applied.summary).toBeUndefined();
      current = applied.document;
    }
    expect(current.scan?.clouds[ids[1] ?? '']?.transform[3]).toBeCloseTo(2.5, 12);
    expect(current.scan?.clouds[ids[2] ?? '']?.transform[3]).toBeCloseTo(4.75, 12);
    expect(current.scan?.clouds[ids[0] ?? '']?.transform).toEqual(IDENTITY);
    expect(Object.values(current.scan?.registrations ?? {}).map((r) => r.method)).toEqual(['bundle', 'bundle']);
  });

  it('takes the gauge from `fixed` and converts the voxel from document units', () => {
    const { ctx, ops } = scripted(bundleAnswer());
    const { doc, ids } = threeStations(ctx, 'mm');
    const result = execute(doc, 'compute_bundle_registration', { edges: loop(ids), fixed: ids[2], voxelSize: 100 }, ctx);
    expect(ops[0]?.params).toMatchObject({ fixed: 2, voxelSize: 0.1 });
    const data = result.data as Data;
    expect(data.fixed).toBe(ids[2]);
    expect(data.records.map((r) => r.fixed)).toEqual([ids[2], ids[2]]);
    // lengths come back in document units (mm)
    expect(data.rms.after).toBeCloseTo(1.6, 9);
    expect(data.cycles[0]?.misclosureTranslation).toBeCloseTo(150, 9);
  });

  it('marks a record unverified when a station RMS is above 2 x the point spacing', () => {
    const rough = scripted(
      bundleAnswer({
        edges: [
          { a: 0, b: 1, pairs: 900, overlap: 0.5, rmsBefore: 0.03, rmsAfter: 0.2 },
          { a: 1, b: 2, pairs: 800, overlap: 0.6, rmsBefore: 0.02, rmsAfter: 0.0015 },
          { a: 2, b: 0, pairs: 700, overlap: 0.7, rmsBefore: 0.08, rmsAfter: 0.001 },
        ],
      }),
    );
    const { doc, ids } = threeStations(rough.ctx);
    const data = execute(doc, 'compute_bundle_registration', { edges: loop(ids) }, rough.ctx).data as Data;
    expect(data.records.map((r) => r.status)).toEqual(['unverified', 'computed']);
    expect(JSON.stringify(data.warnings)).toContain('SCN_REGISTRATION_UNVERIFIED');
  });

  it('composes F . initial . M^-1 and the record F^-1 . pose . M with a ROTATED fixed cloud', () => {
    const rotZ90 = [0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const pair = {
      poses: [IDENTITY, shift(0.5)],
      edges: [{ a: 0, b: 1, pairs: 900, overlap: 0.5, rmsBefore: 0.03, rmsAfter: 0.002 }],
      cycles: [],
      stationPoints: [100, 100],
      stationSpacing: [0.05, 0.05],
    };
    const { ctx, ops } = scripted(bundleAnswer(pair));
    const start: CadDocument = { ...createEmptyDocument(), units: 'm' };
    const a = execute(start, 'attach_point_cloud', { assetKey: KEY_A, transform: rotZ90 }, ctx);
    const b = execute(a.document, 'attach_point_cloud', { assetKey: KEY_B, transform: shift(2) }, ctx);
    const [fixed, moving] = [a.affected[0] ?? '', b.affected[0] ?? ''];
    const result = execute(b.document, 'compute_bundle_registration', { edges: [{ fixed, moving, initial: shift(1) }] }, ctx);
    expect(result.rejected, result.summary).toBeUndefined();
    // rot . T(1) . T(-2) = rot . T(-1): translation (0, -1, 0)
    const sent = (ops[0]?.params['edges'] as { initial: number[] }[])[0]?.initial ?? [];
    [0, -1, 0, 0, 1, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 1].forEach((value, i) => expect(sent[i]).toBeCloseTo(value, 12));
    // record = rot^-1 . T(0.5) . T(2) = rot^-1 . T(2.5)
    const record = (result.data as Data).records[0];
    [0, 1, 0, 0, -1, 0, 0, -2.5, 0, 0, 1, 0, 0, 0, 0, 1].forEach((value, i) => expect(record?.transform[i]).toBeCloseTo(value, 12));
    const applied = execute(b.document, 'apply_registration', { record });
    expect(applied.rejected, applied.summary).toBeUndefined();
    expect(applied.document.scan?.clouds[moving]?.transform[3]).toBeCloseTo(2.5, 12);
    expect(applied.document.scan?.clouds[moving]?.transform[7]).toBeCloseTo(0, 12);
  });

  it('marks a weakly constrained station unverified and refuses a non-rigid initial transform up front', () => {
    const weak = scripted(bundleAnswer({ weakStations: [2] }));
    const { doc, ids } = threeStations(weak.ctx);
    const data = execute(doc, 'compute_bundle_registration', { edges: loop(ids) }, weak.ctx).data as Data;
    expect(data.records.map((r) => r.status)).toEqual(['computed', 'unverified']);
    expect(JSON.stringify(data.warnings)).toContain('weakly constrained');
    const { ctx, ops } = scripted(bundleAnswer());
    const d = threeStations(ctx);
    const scaled = [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const refused = execute(d.doc, 'compute_bundle_registration', { edges: [{ fixed: d.ids[0], moving: d.ids[1], initial: scaled }] }, ctx);
    expect(refused.error?.code).toBe('SCN_REG_BUNDLE_GRAPH');
    expect(refused.document).toBe(d.doc);
    expect(ops).toHaveLength(0);
  });

  it('refuses a bundle that did not converge or whose edge overlaps under 10 %, with the records in data', () => {
    for (const extra of [
      { converged: false },
      {
        edges: [
          { a: 0, b: 1, pairs: 40, overlap: 0.04, rmsBefore: 0.1, rmsAfter: 0.01 },
          { a: 1, b: 2, pairs: 80, overlap: 0.6, rmsBefore: 0.02, rmsAfter: 0.0015 },
          { a: 2, b: 0, pairs: 70, overlap: 0.7, rmsBefore: 0.08, rmsAfter: 0.001 },
        ],
      },
    ]) {
      const { ctx } = scripted(bundleAnswer(extra));
      const { doc, ids } = threeStations(ctx);
      const result = execute(doc, 'compute_bundle_registration', { edges: loop(ids) }, ctx);
      expect(result.error?.code).toBe('SCN_REG_NOT_CONVERGED');
      expect(result.document).toBe(doc);
      expect((result.data as Data).records.length).toBeGreaterThan(0);
    }
  });

  it('passes the native refusals through by name and refuses bad input without calling the op', () => {
    const { ctx, ops } = scripted(bundleAnswer());
    const { doc, ids } = threeStations(ctx);
    const code = (params: Record<string, unknown>, context = ctx): string | undefined =>
      execute(doc, 'compute_bundle_registration', params, context).error?.code;
    expect(code({ edges: [{ fixed: ids[0], moving: ids[0] }] })).toBe('SCN_REG_SAME_CLOUD');
    expect(code({ edges: [{ fixed: ids[0], moving: 'cloud-0.0' }] })).toBe('SCN_CLOUD_NOT_FOUND');
    expect(code({ edges: loop(ids), fixed: 'cloud-0.0' })).toBe('SCN_REG_BUNDLE_GRAPH');
    expect(ops).toHaveLength(0);
    for (const native of [
      'SCN_REG_BUNDLE_DISCONNECTED',
      'SCN_REG_BUNDLE_NO_OVERLAP',
      'SCN_REG_BUNDLE_LIMIT',
      'SCN_REG_BUNDLE_GRAPH',
      'SCN_REG_BUNDLE_TOO_FEW_POINTS',
      'NATIVE_TOOL_MISSING',
    ]) {
      const failing = scripted(() => ({ ok: false, code: native, message: 'refused by the op' }));
      expect(code({ edges: loop(ids) }, failing.ctx)).toBe(native);
    }
    expect(code({ edges: loop(ids) }, { ...defaultContext(), pointClouds: null })).toBe('SCN_ASSET_UNAVAILABLE');
    const malformed = scripted(() => opOk({ poses: [] }));
    expect(code({ edges: loop(ids) }, malformed.ctx)).toBe('SCN_PARAM_INVALID');
    for (const bad of [
      { edges: [] },
      { edges: loop(ids), voxelSize: 0 },
      { edges: loop(ids), maxPointsPerStation: 0.5 },
      { edges: loop(ids), maxPointsPerStation: 29 },
      { edges: loop(ids), maxPointsPerStation: 200001 },
      { edges: loop(ids), maxIterations: 0 },
      { edges: loop(ids), maxIterations: 201 },
    ])
      expect(execute(doc, 'compute_bundle_registration', bad, ctx).rejected).toBe(true);
  });

  it('refuses a cloud whose placement cannot be inverted when an initial transform needs it', () => {
    const { ctx } = scripted(bundleAnswer());
    const { doc, ids } = threeStations(ctx);
    const id = ids[1] ?? '';
    const scan = doc.scan;
    const cloud = scan?.clouds[id];
    if (scan === undefined || cloud === undefined) throw new Error('the fixture attaches three clouds');
    const broken: CadDocument = {
      ...doc,
      scan: { ...scan, clouds: { ...scan.clouds, [id]: { ...cloud, transform: new Array<number>(16).fill(0) } } },
    };
    expect(execute(broken, 'compute_bundle_registration', { edges: loop(ids) }, ctx).error?.code).toBe('SCN_PARAM_INVALID');
  });

  it('is pure', () => {
    const { ctx } = scripted(bundleAnswer());
    const { doc, ids } = threeStations(ctx);
    expectPure(doc, () => execute(doc, 'compute_bundle_registration', { edges: loop(ids) }, ctx));
  });
});
