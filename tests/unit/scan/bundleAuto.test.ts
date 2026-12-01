/**
 * compute_bundle_registration with automatic edges (plant 10 §13.16): the op building (stations, defaults, document units), the discovery
 * report (ids, units, warnings), the refusals and purity, on a port whose native answer is scripted (the numerics: llull-cloud
 * tests/bundle_auto.rs, and end to end in server/tests/scanNativeBundle.test.ts).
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

const pair = (a: number, b: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  a,
  b,
  boundsOverlap: 0.9,
  verdict: 'kept',
  inlierRatio: 0.3,
  overlap: 0.8,
  coreOverlap: 0.85,
  rms: 0.04,
  alternatives: 0,
  strongestAlternative: null,
  detail: null,
  ...extra,
});

const discovery = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  candidates: 3,
  tested: 3,
  truncated: false,
  maxCandidatePairs: 45,
  minOverlap: 0.15,
  loopToleranceDeg: 15,
  loopToleranceFraction: 0.1,
  seed: 1,
  ransacIterations: 10000,
  unresolved: [],
  bridges: [],
  edges: [pair(0, 1), pair(1, 2)],
  dropped: [
    pair(0, 2, { verdict: 'ambiguous', alternatives: 1, strongestAlternative: { overlap: 0.8, rotationDeg: 90, translationM: 2 } }),
  ],
  ...extra,
});

const answerDiscovery = discovery();

const answer =
  (extra: Record<string, unknown> = {}) =>
  (op: CloudOp): CloudOpResult =>
    op.kind === 'register_bundle'
      ? opOk({
          poses: [IDENTITY, shift(0.5), shift(-0.25)],
          fixed: 0,
          edges: [
            { a: 0, b: 1, pairs: 900, overlap: 0.5, rmsBefore: 0.03, rmsAfter: 0.002 },
            { a: 1, b: 2, pairs: 800, overlap: 0.6, rmsBefore: 0.02, rmsAfter: 0.0015 },
          ],
          cycles: [],
          iterations: 7,
          converged: true,
          voxel: 0.08,
          rmsBefore: 0.04,
          rmsAfter: 0.0016,
          stationPoints: [100, 100, 100],
          stationSpacing: [0.05, 0.05, 0.05],
          weakStations: [],
          discovery: discovery(),
          ...extra,
        })
      : opOk({});

function scripted(reply: (op: CloudOp) => CloudOpResult): { ctx: ExecutionContext; ops: CloudOp[] } {
  const port = fixturePort(
    [KEY_A, KEY_B, KEY_C].map((key) => ({ key, points: [[0, 0, 0]] })),
    reply,
  );
  return { ctx: { ...defaultContext(), pointClouds: port }, ops: port.ops };
}

function stations(ctx: ExecutionContext, units: 'm' | 'mm' = 'm'): { doc: CadDocument; ids: string[] } {
  const start: CadDocument = { ...createEmptyDocument(), units };
  const a = execute(start, 'attach_point_cloud', { assetKey: KEY_A }, ctx);
  const b = execute(a.document, 'attach_point_cloud', { assetKey: KEY_B, transform: shift(2) }, ctx);
  const c = execute(b.document, 'attach_point_cloud', { assetKey: KEY_C, transform: shift(5) }, ctx);
  return { doc: c.document, ids: [a, b, c].map((r) => r.affected[0] ?? '') };
}

type Pair = { fixed: string; moving: string; verdict: string; rms: number | null; strongestAlternative: { translation: number } | null };
type Data = {
  records: {
    fixed: string;
    moving: string;
    method: string;
    status: string;
    transform: number[];
    provenance: { algorithmVersion: string; seed?: number; thresholds?: Record<string, number> };
  }[];
  edges: { fixed: string; moving: string }[];
  discovery: { tested: number; loopToleranceFraction: number; edges: Pair[]; dropped: Pair[] };
  warnings: { code: string; message: string }[];
};

const goodBridge = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  a: 0,
  b: 1,
  verified: true,
  reasons: [],
  support: 0.9,
  supportBefore: 0.9,
  discoveryOverlap: 0.8,
  rmsAfter: 0.002,
  rmsReference: 0.006,
  rmsReferenceKind: 'other_edges',
  discoveryRms: 0.04,
  rotationDeg: 0.3,
  displacementM: 0.03,
  behind: [1],
  ...extra,
});

describe('compute_bundle_registration edges "auto"', () => {
  it('sends the stations in order with the discovery settings in document metres and reports every tested pair by cloud id', () => {
    const { ctx, ops } = scripted(answer());
    const { doc, ids } = stations(ctx, 'mm');
    const result = execute(
      doc,
      'compute_bundle_registration',
      {
        edges: 'auto',
        stations: ids,
        fixed: ids[1],
        voxelSize: 100,
        maxCandidatePairs: 10,
        minOverlap: 0.3,
        ransacIterations: 4000,
        seed: 7,
        globalVoxelSize: 200,
      },
      ctx,
    );
    expect(result.rejected, result.summary).toBeUndefined();
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    expect(ops).toHaveLength(1);
    expect(ops[0]?.kind).toBe('register_bundle');
    expect(ops[0]?.clouds).toHaveLength(3);
    expect(ops[0]?.params).toEqual({
      edges: 'auto',
      fixed: 1,
      voxelSize: 0.1,
      maxCandidatePairs: 10,
      minOverlap: 0.3,
      ransacIterations: 4000,
      seed: 7,
      globalVoxelSize: 0.2,
    });
    const data = result.data as Data;
    expect(data.records.map((r) => [r.fixed, r.moving, r.method])).toEqual([
      [ids[1], ids[0], 'bundle'],
      [ids[1], ids[2], 'bundle'],
    ]);
    expect(data.edges.map((e) => [e.fixed, e.moving])).toEqual([
      [ids[0], ids[1]],
      [ids[1], ids[2]],
    ]);
    expect(data.records[0]?.provenance).toMatchObject({
      algorithmVersion: expect.stringContaining('/bundle-auto-3'),
      seed: 1,
      thresholds: { minOverlap: 0.15, ransacIterations: 10000, maxCandidatePairs: 45 },
    });
    expect(data.discovery.tested).toBe(3);
    expect(data.discovery.edges.map((p) => [p.fixed, p.moving, p.verdict])).toEqual([
      [ids[0], ids[1], 'kept'],
      [ids[1], ids[2], 'kept'],
    ]);
    // lengths in document units (mm)
    expect(data.discovery.edges[0]?.rms).toBeCloseTo(40, 9);
    expect(data.discovery.loopToleranceFraction).toBe(0.1);
    expect(data.discovery.dropped[0]).toMatchObject({ fixed: ids[0], moving: ids[2], verdict: 'ambiguous' });
    expect(data.discovery.dropped[0]?.strongestAlternative?.translation).toBeCloseTo(2000, 9);
    expect(data.warnings.map((w) => w.code)).toEqual(['SCN_REG_BUNDLE_EDGE_DROPPED']);
    expect(result.summary).toContain('edges found automatically: 2 of 3 tested pair(s) kept');
    expect(result.summary).toContain('ambiguous');
  });

  it('is the default when edges are omitted: the first station is the gauge and no optional field is sent', () => {
    const { ctx, ops } = scripted(answer({ discovery: discovery({ truncated: true, candidates: 10 }) }));
    const { doc, ids } = stations(ctx);
    const result = execute(doc, 'compute_bundle_registration', { stations: ids }, ctx);
    expect(result.rejected, result.summary).toBeUndefined();
    expect(ops[0]?.params).toEqual({ edges: 'auto', fixed: 0 });
    expect(result.summary).toContain('7 lower-ranked pair(s) not tested');
    // the records apply like those of the explicit mode
    const record = (result.data as Data).records[0];
    expect(execute(doc, 'apply_registration', { record }).rejected).toBeUndefined();
  });

  it('warns about an inconsistent drop with its detail, and not about a low overlap or a missing match', () => {
    const dropped = ['inconsistent', 'low_overlap', 'no_match', 'too_few_points'].map((verdict, i) =>
      pair(0, 2, { verdict, detail: `detail ${i}` }),
    );
    const { ctx } = scripted(answer({ discovery: discovery({ dropped }) }));
    const { doc, ids } = stations(ctx);
    const data = execute(doc, 'compute_bundle_registration', { stations: ids }, ctx).data as Data;
    expect(data.warnings).toHaveLength(1);
    expect(data.warnings[0]?.message).toContain('inconsistent, not used (detail 0)');
    expect(data.discovery.dropped.map((p) => p.verdict)).toEqual(['inconsistent', 'low_overlap', 'no_match', 'too_few_points']);
  });

  it('reports a tie-broken drop, warns and marks the stations of the unproven pairs unverified', () => {
    const unresolved = [{ dropped: [0, 2], surviving: [[0, 1]] }];
    const { ctx } = scripted(answer({ discovery: discovery({ unresolved }) }));
    const { doc, ids } = stations(ctx);
    const data = execute(doc, 'compute_bundle_registration', { stations: ids }, ctx).data as Data & {
      discovery: { unresolved: { dropped: { fixed: string; moving: string }; surviving: unknown[] }[] };
    };
    expect(data.records.map((r) => [r.moving, r.status])).toEqual([
      [ids[1], 'unverified'],
      [ids[2], 'unverified'],
    ]);
    expect(data.discovery.unresolved[0]?.dropped).toEqual({ fixed: ids[0], moving: ids[2] });
    expect(data.warnings.some((w) => w.message.includes('tie-break'))).toBe(true);
  });

  it('reports bridges, warns about a failed one and marks the stations behind it unverified; a verified bridge only informs', () => {
    const bridge = (a: number, b: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
      a,
      b,
      verified: true,
      reasons: [],
      support: 0.9,
      supportBefore: 0.9,
      discoveryOverlap: 0.8,
      rmsAfter: 0.002,
      rmsReference: 0.006,
      rmsReferenceKind: 'other_edges',
      discoveryRms: 0.04,
      rotationDeg: 0.3,
      displacementM: 0.03,
      behind: [b],
      ...extra,
    });
    const good = scripted(answer({ discovery: discovery({ bridges: [bridge(0, 1), bridge(1, 2)] }) }));
    const { doc, ids } = stations(good.ctx, 'mm');
    const fine = execute(doc, 'compute_bundle_registration', { stations: ids }, good.ctx).data as Data & {
      discovery: { bridges: { fixed: string; moving: string; verified: boolean; displacement: number; behind: string[] }[] };
    };
    expect(fine.discovery.bridges.map((b) => [b.fixed, b.moving, b.verified, b.behind])).toEqual([
      [ids[0], ids[1], true, [ids[1]]],
      [ids[1], ids[2], true, [ids[2]]],
    ]);
    expect(fine.discovery.bridges[0]?.displacement).toBeCloseTo(30, 9);
    expect(fine.records.map((r) => r.status)).toEqual(['computed', 'computed']);
    expect(fine.warnings).toEqual([expect.objectContaining({ code: 'SCN_REG_BUNDLE_EDGE_DROPPED' })]);
    const wrong = bridge(1, 2, { verified: false, reasons: ['RMS too high'], behind: [2] });
    const bad = scripted(answer({ discovery: discovery({ bridges: [bridge(0, 1), wrong] }) }));
    const result = execute(doc, 'compute_bundle_registration', { stations: ids }, bad.ctx);
    const flagged = result.data as Data;
    expect(flagged.records.map((r) => [r.moving, r.status])).toEqual([
      [ids[1], 'computed'],
      [ids[2], 'unverified'],
    ]);
    const warning = flagged.warnings.find((w) => w.code === 'SCN_REG_BUNDLE_BRIDGE_UNVERIFIED');
    expect(warning?.message).toContain('RMS too high');
    expect(warning?.message).toContain(ids[2]);
    expect(result.summary).toContain('2 bridge edge(s) on no cycle');
    expect(result.summary).toContain('UNVERIFIED');
    expect(result.document).toBe(doc);
  });

  it('refuses bad input without calling the op', () => {
    const { ctx, ops } = scripted(answer());
    const { doc, ids } = stations(ctx);
    const code = (params: Record<string, unknown>, context = ctx): string | undefined => {
      const result = execute(doc, 'compute_bundle_registration', params, context);
      expect(result.document).toBe(doc);
      expect(result.affected).toEqual([]);
      return result.error?.code;
    };
    expect(code({ edges: 'auto' })).toBe('SCN_PARAM_INVALID');
    expect(code({})).toBe('SCN_PARAM_INVALID');
    expect(code({ stations: [ids[0], ids[1], ids[0]] })).toBe('SCN_PARAM_INVALID');
    expect(code({ stations: ids, fixed: 'cloud-0.0' })).toBe('SCN_REG_BUNDLE_GRAPH');
    expect(code({ stations: [ids[0], 'cloud-0.0'] })).toBe('SCN_CLOUD_NOT_FOUND');
    expect(code({ stations: ids }, { ...defaultContext(), pointClouds: null })).toBe('SCN_ASSET_UNAVAILABLE');
    // discovery settings with explicit edges, or stations with them, are refused rather than silently ignored
    const explicit = [{ fixed: ids[0], moving: ids[1] }];
    expect(code({ edges: explicit, stations: ids })).toBe('SCN_PARAM_INVALID');
    expect(code({ edges: explicit, maxCandidatePairs: 5 })).toBe('SCN_PARAM_INVALID');
    expect(code({ edges: explicit, seed: 3 })).toBe('SCN_PARAM_INVALID');
    expect(ops).toHaveLength(0);
    for (const bad of [
      { stations: [ids[0]] },
      { stations: ids, maxCandidatePairs: 0 },
      { stations: ids, maxCandidatePairs: 191 },
      { stations: ids, minOverlap: 0 },
      { stations: ids, minOverlap: 1.5 },
      { stations: ids, ransacIterations: 0 },
      { stations: ids, ransacIterations: 1000001 },
      { stations: ids, seed: -1 },
      { stations: ids, seed: 4294967296 },
      { stations: ids, globalVoxelSize: 0 },
      { edges: 'manual', stations: ids },
    ])
      expect(execute(doc, 'compute_bundle_registration', bad, ctx).rejected, JSON.stringify(bad)).toBe(true);
  });

  it('passes the native refusals through by name and refuses a malformed discovery', () => {
    const { ctx } = scripted(answer());
    const { doc, ids } = stations(ctx);
    for (const native of ['SCN_REG_BUNDLE_DISCONNECTED', 'SCN_REG_BUNDLE_LIMIT', 'SCN_REG_BUNDLE_TOO_FEW_POINTS', 'NATIVE_TOOL_MISSING']) {
      const failing = scripted(() => ({ ok: false, code: native, message: 'refused by the op [[0], [1, 2]]' }));
      const result = execute(doc, 'compute_bundle_registration', { stations: ids }, failing.ctx);
      expect(result.error?.code).toBe(native);
      expect(result.summary).toContain('[[0], [1, 2]]');
      expect(result.document).toBe(doc);
      expect(result.affected).toEqual([]);
    }
    const disconnected = scripted(() => ({ ok: false, code: 'SCN_REG_BUNDLE_DISCONNECTED', message: 'groups [[0], [1, 2]]' }));
    expectPure(doc, () => execute(doc, 'compute_bundle_registration', { stations: ids }, disconnected.ctx));
    const without = (key: string): Record<string, unknown> => {
      const { [key]: _removed, ...rest } = pair(0, 1);
      return rest;
    };
    for (const discovery of [
      undefined,
      5,
      { edges: [], dropped: [] },
      { ...(answerDiscovery as object), edges: 1 },
      { ...(answerDiscovery as object), edges: [without('strongestAlternative')] },
      { ...(answerDiscovery as object), edges: [pair(0, 7)] },
      { ...(answerDiscovery as object), dropped: [pair(0, 1, { strongestAlternative: { overlap: 1 } })] },
      { ...(answerDiscovery as object), unresolved: [{ dropped: [0, 9], surviving: [] }] },
      { ...(answerDiscovery as object), bridges: undefined },
      { ...(answerDiscovery as object), bridges: [{ a: 0, b: 1, verified: 'yes' }] },
      ...[
        { behind: [9] },
        { behind: [] },
        { behind: [0] },
        { a: 0, b: 2 },
        { support: 1.5 },
        { rotationDeg: -1 },
        { displacementM: -1 },
      ].map((extra) => ({ ...(answerDiscovery as object), bridges: [goodBridge(extra)] })),
    ]) {
      const malformed = scripted(answer({ discovery }));
      const result = execute(doc, 'compute_bundle_registration', { stations: ids }, malformed.ctx);
      expect(result.error?.code).toBe('SCN_PARAM_INVALID');
      expect(result.document).toBe(doc);
      expect(result.affected).toEqual([]);
    }
    const bundleless = scripted(() => opOk({ poses: [] }));
    expect(execute(doc, 'compute_bundle_registration', { stations: ids }, bundleless.ctx).error?.code).toBe('SCN_PARAM_INVALID');
  });

  it('is pure', () => {
    const { ctx } = scripted(answer());
    const { doc, ids } = stations(ctx);
    expectPure(doc, () => execute(doc, 'compute_bundle_registration', { stations: ids }, ctx));
  });
});
