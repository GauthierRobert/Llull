/**
 * Plant 10 scan commands end to end on the real `llull-compute` through the Node PointCloudPort (the CLI / desktop path): the pack's synthetic
 * CSVs are imported with scan_import, attached, and the registry commands are judged against `synthetic_truth.json` (VC-SCN-31 targets).
 * Skipped with a logged reason without the binary (cargo build --profile compute -p llull-compute in solver/).
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { ExecutionContext } from '@core/commands/types';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { createComputeRunner, jobFolderPrefix } from '../src/native/computeJob';
import { nativeBinaryPath } from '../src/native/nativeBinary';
import { runScanImport } from '../src/scan/scanImport';
import { DEFAULT_IMPORT_OPTIONS } from '../src/scan/scanStore';
import { createPointCloudPort } from '../src/scan/pointCloudPort';
import { requireTool } from '../../tests/requireTool';

const DATA = path.resolve(__dirname, '../../docs/plant/10-pointcloud-brownfield/validation/data');
const TRUTH = (
  JSON.parse(readFileSync(path.join(DATA, 'synthetic_truth.json'), 'utf8')) as { cases: Record<string, Record<string, unknown>> }
).cases;
const BINARY = nativeBinaryPath('llull-compute');
if (BINARY === null)
  console.warn('scanNative: llull-compute not built (cargo build --profile compute -p llull-compute in solver/): skipped');
const native = it.skipIf(requireTool('native:llull-compute', BINARY !== null));

let store = '';
let ctx: ExecutionContext;
beforeAll(() => {
  store = mkdtempSync(path.join(tmpdir(), 'llull-scan-native-'));
  ctx = { ...defaultContext(), pointClouds: createPointCloudPort({ store, env: process.env, binary: BINARY }) };
});
afterAll(() => rmSync(store, { recursive: true, force: true }));

/** Imports a pack file and attaches it to `doc` (metres). */
async function attach(doc: CadDocument, file: string): Promise<{ doc: CadDocument; cloudId: string }> {
  const imported = await runScanImport(
    { path: path.resolve(DATA, file), options: DEFAULT_IMPORT_OPTIONS },
    { runner: createComputeRunner(process.env, BINARY), store, env: process.env },
  );
  if (!imported.ok) throw new Error(`${imported.code}: ${imported.message}`);
  const result = execute(doc, 'attach_point_cloud', { assetKey: imported.assetKey }, ctx);
  return { doc: result.document, cloudId: result.affected[0] ?? '' };
}

const metres = (): CadDocument => ({ ...createEmptyDocument(), units: 'm' });

describe('scan extraction on llull-compute', () => {
  native('extracts CYL-A / B / C within tolerance, snaps DN 100 / 200 / 50 and commits as-built runs (VC-SCN-20, 21)', async () => {
    let doc = metres();
    for (const id of ['CYL-A', 'CYL-B', 'CYL-C']) {
      const truth = TRUTH[id] as { file: string; radius_m: number; noiseSigma_m: number; dn: number; tolerance: { radius_m: number } };
      const attached = await attach(doc, truth.file);
      doc = attached.doc;
      const result = execute(
        doc,
        'extract_pipes',
        { cloudId: attached.cloudId, region: { kind: 'all' }, noiseSigma: truth.noiseSigma_m },
        ctx,
      );
      expect(result.rejected, result.summary).toBeUndefined();
      const first = (result.data as { extractions: { radius: number; snapped: { dn: number }; extraction: unknown }[] }).extractions[0];
      expect(Math.abs((first?.radius ?? 0) - truth.radius_m)).toBeLessThanOrEqual(truth.tolerance.radius_m);
      expect(first?.snapped.dn).toBe(truth.dn);
      const committed = execute(doc, 'commit_asbuilt_extraction', { extraction: first?.extraction, line: id }, ctx);
      expect(committed.rejected, committed.summary).toBeUndefined();
      doc = committed.document;
    }
    const pipes = Object.values(doc.building?.elements ?? {}).filter((e) => e.category === 'pipe');
    expect(pipes.map((p) => (p as { dn?: number }).dn)).toEqual([100, 200, 50]);
    // The whole document replays without any point-cloud port (TR-SCN-04).
    const replayed = execute(doc, 'replay_history', {});
    expect(JSON.stringify(replayed.document.building)).toBe(JSON.stringify(doc.building));
  });

  native('slices CYL-B normal to its axis and fits r = 109.55 ± 1.6 mm (VC-SCN-24)', async () => {
    const truth = TRUTH['CYL-B'] as { axisDirection: number[] };
    const { doc, cloudId } = await attach(metres(), 'synthetic/cyl-b.csv');
    const a = truth.axisDirection;
    const result = execute(
      doc,
      'slice_cloud',
      { cloudId, origin: a.map((v) => v * 1.5), normal: a, thickness: 0.02, fit: 'circle', noiseSigma: 0.002 },
      ctx,
    );
    const circle = (result.data as { circles: { radius: number }[] }).circles[0];
    expect(Math.abs((circle?.radius ?? 0) - 0.10955)).toBeLessThanOrEqual(0.0016);
  });
});

describe('scan centreline trace on llull-compute', () => {
  native(
    'traces ELB-A: 2 straights + 1 bend within the pack tolerances, then commits ONE as-built run through the PI (VC-SCN-22)',
    async () => {
      const truth = TRUTH['ELB-A'] as {
        file: string;
        radius_m: number;
        bendRadius_m: number;
        intersectionPoint_m: number[];
        noiseSigma_m: number;
        tolerance: { radius_m: number; bendRadius_m: number; bendAngle_deg: number; intersectionPoint_m: number };
      };
      const { doc, cloudId } = await attach(metres(), truth.file);
      const traced = execute(doc, 'trace_pipe_centreline', { cloudId, seed: [0.5, 0, 1], noiseSigma: truth.noiseSigma_m }, ctx);
      expect(traced.rejected, traced.summary).toBeUndefined();
      const data = traced.data as {
        straights: { radius: number }[];
        bends: { radius: number; angleDeg: number; intersectionPoint: number[] }[];
        snapped: { dn: number };
        centreline: number[][];
        extractions: { extraction: unknown }[];
        warnings: unknown[];
      };
      expect(data.straights).toHaveLength(2);
      expect(data.bends).toHaveLength(1);
      const bend = data.bends[0];
      expect(Math.abs((bend?.radius ?? 0) - truth.bendRadius_m)).toBeLessThanOrEqual(truth.tolerance.bendRadius_m);
      expect(Math.abs((bend?.angleDeg ?? 0) - 90)).toBeLessThanOrEqual(truth.tolerance.bendAngle_deg);
      expect(Math.hypot(...truth.intersectionPoint_m.map((v, i) => v - (bend?.intersectionPoint[i] ?? 0)))).toBeLessThanOrEqual(
        truth.tolerance.intersectionPoint_m,
      );
      for (const straight of data.straights)
        expect(Math.abs(straight.radius - truth.radius_m)).toBeLessThanOrEqual(truth.tolerance.radius_m);
      expect(data.snapped.dn).toBe(100);
      expect(data.warnings).toEqual([]);
      const committed = execute(doc, 'commit_asbuilt_extraction', { extraction: data.extractions[0]?.extraction, line: 'L-22' }, ctx);
      expect(committed.rejected, committed.summary).toBeUndefined();
      const pipe = committed.document.building?.elements[committed.affected[1] ?? ''] as unknown as { points: number[][]; dn: number };
      expect(pipe.dn).toBe(100);
      expect(pipe.points).toHaveLength(3);
      expect(Math.abs((pipe.points[1]?.[0] ?? 0) - 1.6524)).toBeLessThanOrEqual(truth.tolerance.intersectionPoint_m);
      const replayed = execute(committed.document, 'replay_history', {});
      expect(JSON.stringify(replayed.document.building)).toBe(JSON.stringify(committed.document.building));
    },
  );

  native(
    'a seed off the pipe is SCN_FIT_NO_MODEL and a region above the load cap is SCN_QUERY_LIMIT, both leave the document unchanged',
    async () => {
      const { doc, cloudId } = await attach(metres(), 'synthetic/elb-a.csv');
      const beside = execute(doc, 'trace_pipe_centreline', { cloudId, seed: [0.5, 0.3, 1] }, ctx);
      expect(beside.error?.code).toBe('SCN_FIT_NO_MODEL');
      expect(beside.document).toBe(doc);
      const capped = createPointCloudPort({ store, env: { ...process.env }, binary: BINARY });
      const loadCapped = {
        ...ctx,
        pointClouds: {
          ...capped,
          compute: (op: Parameters<typeof capped.compute>[0]) => capped.compute({ ...op, params: { ...op.params, maxLoadPoints: 100 } }),
        },
      };
      const limit = execute(doc, 'trace_pipe_centreline', { cloudId, seed: [0.5, 0, 1] }, loadCapped);
      expect(limit.error?.code).toBe('SCN_QUERY_LIMIT');
      expect(limit.document).toBe(doc);
    },
  );

  native('a trace that outlives the host timeout kills its child, commits nothing and leaves no job folder', async () => {
    const { doc, cloudId } = await attach(metres(), 'synthetic/elb-a.csv');
    const folders = (): string[] => readdirSync(tmpdir()).filter((name) => name.startsWith(jobFolderPrefix()));
    const before = new Set(folders());
    const impatient = createPointCloudPort({ store, env: { ...process.env, LLULL_SCAN_OP_TIMEOUT_S: '0.001' }, binary: BINARY });
    const result = execute(doc, 'trace_pipe_centreline', { cloudId, seed: [0.5, 0, 1] }, { ...ctx, pointClouds: impatient });
    expect(result.error?.code).toBe('NATIVE_TIMEOUT');
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    expect(folders().filter((name) => !before.has(name))).toEqual([]);
  });
});

describe('scan comparison on llull-compute', () => {
  native('DEV-A deviation (VC-SCN-41, 42) and CLH-A clash (VC-SCN-43, 52) on pipe runs', async () => {
    const dev = TRUTH['DEV-A'] as { expected: Record<string, number>; tolerance: { meshSagitta_m_at_64_segments: number } };
    const { doc: withCloud, cloudId } = await attach(metres(), 'synthetic/clh-a.csv');
    const designed = execute(
      withCloud,
      'add_pipe_run',
      {
        points: [
          [0, -0.025, 0],
          [2, -0.025, 0],
        ],
        dn: 200,
        diameter: 0.2191,
      },
      ctx,
    );
    const pipeId = designed.affected[0];
    const analytic = execute(
      designed.document,
      'cloud_to_model_deviation',
      { cloudId, entityIds: [pipeId], maxDistance: 0.1, threshold: 0.01 },
      ctx,
    );
    expect(analytic.rejected, analytic.summary).toBeUndefined();
    const row = (analytic.data as { results: Record<string, number>[] }).results[0] ?? {};
    expect(Math.abs((row['max'] ?? 0) - (dev.expected['signedDistanceMax_m'] ?? 0))).toBeLessThanOrEqual(1e-6);
    expect(Math.abs((row['min'] ?? 0) - (dev.expected['signedDistanceMin_m'] ?? 0))).toBeLessThanOrEqual(1e-6);
    expect(Math.abs((row['rms'] ?? 0) - (dev.expected['rmsDistance_m'] ?? 0))).toBeLessThanOrEqual(1e-6);
    expect(row['fractionBeyondThreshold']).toBe(dev.expected['pointsBeyond10mm_fraction']);
    expect(Math.abs((row['fittedAxisOffset'] ?? 0) - 0.025)).toBeLessThanOrEqual(1e-5);
    const meshed = execute(
      designed.document,
      'cloud_to_model_deviation',
      { cloudId, entityIds: [pipeId], model: 'tessellated', segments: 64, maxDistance: 0.1, threshold: 0.01 },
      ctx,
    );
    const meshRow = (meshed.data as { results: Record<string, number>[] }).results[0] ?? {};
    const bound = dev.tolerance.meshSagitta_m_at_64_segments;
    expect(meshRow['modelErrorBound']).toBeCloseTo(bound, 12);
    expect(Math.abs((meshRow['max'] ?? 0) - (row['max'] ?? 0))).toBeLessThanOrEqual(bound);
    expect(Math.abs((meshRow['min'] ?? 0) - (row['min'] ?? 0))).toBeLessThanOrEqual(bound);

    const clh = TRUTH['CLH-A'] as { designs: { designAxisOffset_m: number[]; minGap_m: number; status: string; tolerance_m: number }[] };
    let doc = withCloud;
    const ids: string[] = [];
    for (const design of clh.designs) {
      const [, , z] = design.designAxisOffset_m;
      const added = execute(
        doc,
        'add_pipe_run',
        {
          points: [
            [0, 0, z],
            [2, 0, z],
          ],
          dn: 150,
          diameter: 0.1683,
        },
        ctx,
      );
      doc = added.document;
      ids.push(added.affected[0] ?? '');
    }
    const clash = execute(doc, 'check_asbuilt_clash', { cloudId, entityIds: ids, clearance: 0.075 }, ctx);
    const data = clash.data as {
      results: { status: string; minGap: number }[];
      reviewRequired: { value: boolean };
      minPointsInVolume: { defaulted: boolean };
    };
    data.results.forEach((result, i) => {
      const design = clh.designs[i];
      expect(result.status).toBe(design?.status);
      expect(Math.abs(result.minGap - (design?.minGap_m ?? 0))).toBeLessThanOrEqual(design?.tolerance_m ?? 0);
    });
    expect(data.reviewRequired.value).toBe(true);
    expect(data.minPointsInVolume.defaulted).toBe(true);

    // RS-4 device "gpu" (VC-SCN-60 b / c): the clash equals the CPU-only result; the deviation numbers are the CPU's and the GPU picture,
    // when this llull-compute was built with --features gpu and an adapter exists, stays within epsilon_gpu (else a logged fallback).
    const onGpu = execute(doc, 'check_asbuilt_clash', { cloudId, entityIds: ids, clearance: 0.075, device: 'gpu' }, ctx);
    expect((onGpu.data as { results: unknown[] }).results).toEqual(data.results);
    const pictured = execute(
      designed.document,
      'cloud_to_model_deviation',
      { cloudId, entityIds: [pipeId], maxDistance: 0.1, threshold: 0.01, device: 'gpu' },
      ctx,
    );
    const gpuData = pictured.data as {
      results: unknown[];
      gpu?: { epsilon: number; maxDifferenceFromCpu: number; deterministic: boolean };
      nativeWarnings?: { code: string }[];
    };
    expect(gpuData.results).toEqual((analytic.data as { results: unknown[] }).results);
    if (gpuData.gpu === undefined) {
      expect(gpuData.nativeWarnings?.map((w) => w.code)).toContain('SCN_GPU_FALLBACK');
      console.warn(`scanNative: GPU picture not drawn (${JSON.stringify(gpuData.nativeWarnings)})`);
    } else {
      expect(gpuData.gpu.deterministic).toBe(false);
      expect(gpuData.gpu.maxDifferenceFromCpu).toBeLessThanOrEqual(gpuData.gpu.epsilon);
    }
  });
});

describe('scan registration on llull-compute', () => {
  native('registers TGT-A by sphere targets and places the moving station (VC-SCN-31)', async () => {
    const truth = TRUTH['TGT-A'] as {
      centresStation1_m: number[][];
      centresStation2_m: number[][];
      rotationMatrix_station2_to_station1: number[][];
      translation_m: number[];
    };
    const a = await attach(metres(), 'synthetic/tgt-a-station1.csv');
    const b = await attach(a.doc, 'synthetic/tgt-a-station2.csv');
    const targets = truth.centresStation1_m.map((fixed, i) => ({
      name: `T${i + 1}`,
      kind: 'sphere',
      fixedPoint: fixed,
      movingPoint: truth.centresStation2_m[i],
      radius: 0.0725,
    }));
    const computed = execute(b.doc, 'compute_registration', { fixed: a.cloudId, moving: b.cloudId, method: 'targets', targets }, ctx);
    expect(computed.rejected, computed.summary).toBeUndefined();
    const record = (computed.data as { record: { transform: number[] } }).record;
    const r = truth.rotationMatrix_station2_to_station1;
    const t = truth.translation_m;
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++)
        expect(Math.abs((record.transform[row * 4 + col] ?? 0) - (r[row]?.[col] ?? 0))).toBeLessThan(0.05 * (Math.PI / 180) * 2);
      expect(Math.abs((record.transform[row * 4 + 3] ?? 0) - (t[row] ?? 0))).toBeLessThan(0.003);
    }
    const applied = execute(b.doc, 'apply_registration', { record }, ctx);
    expect(applied.rejected, applied.summary).toBeUndefined();
    // The moving station's first target now lies on the fixed one.
    const near = execute(
      applied.document,
      'nearest_cloud_point',
      { cloudId: b.cloudId, point: truth.centresStation1_m[0], maxDistance: 0.2 },
      ctx,
    ).data as { distance: number };
    expect(near.distance).toBeGreaterThan(0.06);
    expect(near.distance).toBeLessThan(0.085);
    const two = execute(
      b.doc,
      'compute_registration',
      { fixed: a.cloudId, moving: b.cloudId, method: 'targets', targets: targets.slice(0, 2) },
      ctx,
    );
    expect(two.error?.code).toBe('SCN_REG_TARGETS_INSUFFICIENT');
  });
});

describe('scan steel member on llull-compute', () => {
  native(
    'fits STL-A (IPE 300), refines the axis, reports what a one-sided scan resolves and commits the as-built member (VC-SCN-23, SC-SCN-05)',
    async () => {
      const truth = TRUTH['STL-A'] as {
        file: string;
        h_mm: number;
        b_mm: number;
        tf_mm: number;
        sectionCentre_m: [number, number, number];
        noiseSigma_m: number;
        tolerance: { h_mm: number; b_mm: number; axisAngle_deg: number; sectionCentre_m: number };
      };
      const attached = await attach(metres(), truth.file);
      const doc = execute(attached.doc, 'add_level', { name: 'Ref', elevation: 0 }).document;
      const region = { kind: 'box', min: [4.8, 0.9, 3.8], max: [5.2, 3.1, 4.2] };
      const fitted = execute(
        doc,
        'fit_steel_member',
        { cloudId: attached.cloudId, region, families: ['IPE', 'HEA', 'HEB'], noiseSigma: truth.noiseSigma_m },
        ctx,
      );
      expect(fitted.rejected, fitted.summary).toBeUndefined();
      const data = fitted.data as {
        candidates: { profile: string }[];
        measured: {
          hMm: number;
          bMm: number;
          twMm: number | null;
          tfMm: number | null;
          tfResidualMm: number | null;
          twTfReason: string | null;
        };
        axis: { direction: number[] };
        axisRefinement: { applied: boolean; faces: number };
        warnings: { code: string }[];
        extractions: { extraction: unknown }[];
      };
      expect(data.candidates[0]?.profile).toBe('IPE300');
      expect(Math.abs(data.measured.hMm - truth.h_mm)).toBeLessThanOrEqual(truth.tolerance.h_mm);
      expect(Math.abs(data.measured.bMm - truth.b_mm)).toBeLessThanOrEqual(truth.tolerance.b_mm);
      const angle = (Math.acos(Math.min(1, Math.abs(data.axis.direction[1] ?? 0))) * 180) / Math.PI;
      expect(angle).toBeLessThanOrEqual(truth.tolerance.axisAngle_deg);
      expect(data.axisRefinement.applied, JSON.stringify(data.axisRefinement)).toBe(true);
      expect(data.axisRefinement.faces).toBeGreaterThanOrEqual(4);
      // The pack scan is one-sided: the web (7 sigma, one face seen) is not resolved and says why; the flange is measured near its catalogue value.
      expect(data.measured.twMm).toBeNull();
      expect(data.measured.twTfReason).toContain('tw:');
      expect(Math.abs((data.measured.tfMm ?? Number.NaN) - truth.tf_mm)).toBeLessThanOrEqual(1.5);
      expect(data.measured.tfResidualMm).toBeGreaterThan(0);
      expect(data.warnings.map((w) => w.code)).not.toContain('SCN_STEEL_THICKNESS_MISMATCH');
      const committed = execute(doc, 'commit_asbuilt_extraction', { extraction: data.extractions[0]?.extraction }, ctx);
      expect(committed.rejected, committed.summary).toBeUndefined();
      const member = committed.document.building?.elements[committed.affected[1] ?? ''] as unknown as {
        profile: string;
        role: string;
        start: number[];
        asBuilt: { extractionId: string };
      };
      expect(member.profile).toBe('IPE300');
      expect(member.role).toBe('beam');
      expect(Math.abs((member.start[0] ?? 0) - truth.sectionCentre_m[0])).toBeLessThanOrEqual(truth.tolerance.sectionCentre_m);
      expect(Math.abs((member.start[2] ?? 0) - truth.sectionCentre_m[2])).toBeLessThanOrEqual(truth.tolerance.sectionCentre_m);
      expect(member.asBuilt.extractionId).toBe(committed.affected[0]);
      const replayed = execute(committed.document, 'replay_history', {});
      expect(JSON.stringify(replayed.document.building)).toBe(JSON.stringify(committed.document.building));
    },
  );

  native('a two-sided IPE 300 with an 11 mm web: tw / tf measured through the binary, the thick web warns by name', async () => {
    const outline: [number, number][] = [
      [-0.075, -0.15],
      [0.075, -0.15],
      [0.075, -0.1393],
      [0.0055, -0.1393],
      [0.0055, 0.1393],
      [0.075, 0.1393],
      [0.075, 0.15],
      [-0.075, 0.15],
      [-0.075, 0.1393],
      [-0.0055, 0.1393],
      [-0.0055, -0.1393],
      [-0.075, -0.1393],
    ];
    const edges = outline.map((a, i) => ({ a, b: outline[(i + 1) % outline.length] ?? a }));
    const lengths = edges.map(({ a, b }) => Math.hypot(b[0] - a[0], b[1] - a[1]));
    const total = lengths.reduce((sum, length) => sum + length, 0);
    let state = 12345;
    const uniform = (): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return (state + 0.5) / 4294967296;
    };
    const gauss = (): number => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
    const rows = ['x_m,y_m,z_m'];
    for (let n = 0; n < 12000; n++) {
      let s = uniform() * total;
      let i = 0;
      while (i < edges.length - 1 && s > (lengths[i] ?? 0)) s -= lengths[i++] ?? 0;
      const edge = edges[i];
      if (edge === undefined) continue;
      const t = s / (lengths[i] || 1);
      const x = 5 + edge.a[0] + t * (edge.b[0] - edge.a[0]) + 0.0004 * gauss();
      const z = 4 + edge.a[1] + t * (edge.b[1] - edge.a[1]) + 0.0004 * gauss();
      rows.push(`${x.toFixed(6)},${(1 + 2 * uniform()).toFixed(6)},${z.toFixed(6)}`);
    }
    const file = path.join(store, 'ipe300-thick-web.csv');
    writeFileSync(file, rows.join('\n'));
    const attached = await attach(metres(), file);
    const result = execute(
      attached.doc,
      'fit_steel_member',
      { cloudId: attached.cloudId, region: { kind: 'all' }, families: ['IPE'], noiseSigma: 0.0004 },
      ctx,
    );
    expect(result.rejected, result.summary).toBeUndefined();
    const data = result.data as {
      candidates: { profile: string }[];
      measured: { twMm: number | null; tfMm: number | null; twCatalogueMm: number | null };
      axisRefinement: { applied: boolean };
      warnings: { code: string; message: string }[];
    };
    expect(data.candidates[0]?.profile).toBe('IPE300');
    expect(Math.abs((data.measured.twMm ?? Number.NaN) - 11)).toBeLessThanOrEqual(0.5);
    expect(Math.abs((data.measured.tfMm ?? Number.NaN) - 10.7)).toBeLessThanOrEqual(0.5);
    expect(data.measured.twCatalogueMm).toBe(7.1);
    expect(data.axisRefinement.applied).toBe(true);
    const mismatch = data.warnings.filter((w) => w.code === 'SCN_STEEL_THICKNESS_MISMATCH');
    expect(mismatch).toHaveLength(1);
    expect(mismatch[0]?.message).toContain('IPE300 web thickness tw');
  });
});

/** A small asymmetric room (floor, walls, boxes, a column, a ramp) sampled with a seeded generator, as `x_m,y_m,z_m` CSV text. */
function roomCsv(seed: number, map: (p: number[]) => number[], keep: (p: number[]) => boolean = () => true): string {
  let state = seed;
  const unit = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
  const parts: [number, (u: number, v: number) => number[]][] = [
    [9000, (u, v) => [u * 6, v * 4, 0]],
    [6000, (u, v) => [u * 6, 0, v * 2.5]],
    [3000, (u, v) => [0, u * 4, v * 2.5]],
    [3000, (u, v) => [2 + u, 1 + v * 1.5, 0.8]],
    [3000, (u, v) => [4 + u * 1.5, 2 + v, 0.1 + u * 1.2]],
    [2000, (u, v) => [2 + u, 1, v * 0.8]],
    [2500, (u, v) => [1 + 0.3 * Math.cos(2 * Math.PI * u), 3 + 0.3 * Math.sin(2 * Math.PI * u), v * 2.2]],
    [1500, (u, v) => [4.8 + u * 0.15, 3.2 + v * 0.7, 0.05 + u * 0.1]],
  ];
  const rows = ['x_m,y_m,z_m'];
  for (const [count, surface] of parts)
    for (let i = 0; i < count; i += 1) {
      const raw = surface(unit(), unit()).map((value) => value + 0.001 * (unit() - 0.5));
      if (!keep(raw)) continue;
      const p = map(raw);
      rows.push(p.map((value) => value.toFixed(5)).join(','));
    }
  return rows.join('\n');
}

describe('global registration on llull-compute (FR-SCN-24)', () => {
  // moving = R^T (x - t): truth maps moving -> fixed by x = R y + t (R: 60 degrees about (1, 2, 2) / 3)
  const [c, s] = [0.5, Math.sqrt(3) / 2];
  const k = [1 / 3, 2 / 3, 2 / 3];
  const rotation = [
    [c + k[0]! * k[0]! * (1 - c), k[0]! * k[1]! * (1 - c) - k[2]! * s, k[0]! * k[2]! * (1 - c) + k[1]! * s],
    [k[1]! * k[0]! * (1 - c) + k[2]! * s, c + k[1]! * k[1]! * (1 - c), k[1]! * k[2]! * (1 - c) - k[0]! * s],
    [k[2]! * k[0]! * (1 - c) - k[1]! * s, k[2]! * k[1]! * (1 - c) + k[0]! * s, c + k[2]! * k[2]! * (1 - c)],
  ];
  const t = [3, -2, 1.5];
  const inverse = (p: number[]): number[] => {
    const d = [p[0]! - t[0]!, p[1]! - t[1]!, p[2]! - t[2]!];
    return [0, 1, 2].map((col) => rotation[0]![col]! * d[0]! + rotation[1]![col]! * d[1]! + rotation[2]![col]! * d[2]!);
  };
  /** The moving cloud is PARTIAL: the part of the room with x >= 4.5 is cropped away before the motion. */
  const partial = (p: number[]): boolean => p[0]! < 4.5;

  /** Attaches the two room CSVs (fixed, moving) and returns the document with their ids. */
  async function attachRooms(fixedCsv: string, movingCsv: string): Promise<{ doc: CadDocument; fixed: string; moving: string }> {
    const folder = mkdtempSync(path.join(tmpdir(), 'llull-scan-room-'));
    try {
      writeFileSync(path.join(folder, 'fixed.csv'), fixedCsv);
      writeFileSync(path.join(folder, 'moving.csv'), movingCsv);
      const importOne = async (file: string): Promise<string> => {
        const imported = await runScanImport(
          { path: path.join(folder, file), options: DEFAULT_IMPORT_OPTIONS },
          { runner: createComputeRunner(process.env, BINARY), store, env: process.env },
        );
        if (!imported.ok) throw new Error(`${imported.code}: ${imported.message}`);
        return imported.assetKey;
      };
      const fixedAttached = execute(metres(), 'attach_point_cloud', { assetKey: await importOne('fixed.csv') }, ctx);
      const movingAttached = execute(fixedAttached.document, 'attach_point_cloud', { assetKey: await importOne('moving.csv') }, ctx);
      return { doc: movingAttached.document, fixed: fixedAttached.affected[0] ?? '', moving: movingAttached.affected[0] ?? '' };
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  native(
    'registers a rotated, translated PARTIAL copy of a room with no targets and no initial transform, then refines with ICP',
    async () => {
      const rooms = await attachRooms(
        roomCsv(11, (p) => p),
        roomCsv(22, inverse, partial),
      );
      const params = { fixed: rooms.fixed, moving: rooms.moving, method: 'global+icp', seed: 1 };
      const result = execute(rooms.doc, 'compute_registration', params, ctx);
      expect(result.rejected, result.summary).toBeUndefined();
      const record = (result.data as { record: { transform: number[]; method: string } }).record;
      expect(record.method).toBe('global+icp');
      let trace = 0;
      for (let i = 0; i < 3; i += 1) for (let j = 0; j < 3; j += 1) trace += (record.transform[i * 4 + j] ?? 0) * (rotation[i]?.[j] ?? 0);
      const rotationDeg = (Math.acos(Math.min(1, Math.max(-1, (trace - 1) / 2))) * 180) / Math.PI;
      expect(rotationDeg).toBeLessThanOrEqual(0.5);
      for (const axis of [0, 1, 2]) expect(Math.abs((record.transform[axis * 4 + 3] ?? 0) - (t[axis] ?? 0))).toBeLessThanOrEqual(0.05);
      const again = execute(rooms.doc, 'compute_registration', params, ctx);
      expect((again.data as { record: { transform: number[] } }).record.transform).toEqual(record.transform);
    },
  );

  native(
    'registers the same partial room 1e5 m from the document origin with global and global+icp (centred on each cloud, not the origin)',
    async () => {
      const offset = [1e5, -1e5, 0];
      const rooms = await attachRooms(
        roomCsv(11, (p) => p.map((v, i) => v + offset[i]!)),
        roomCsv(22, (p) => inverse(p).map((v, i) => v + offset[i]!), partial),
      );
      for (const method of ['global', 'global+icp']) {
        const result = execute(rooms.doc, 'compute_registration', { fixed: rooms.fixed, moving: rooms.moving, method, seed: 1 }, ctx);
        expect(result.rejected, `${method}: ${result.summary}`).toBeUndefined();
        const found = (result.data as { record: { transform: number[] } }).record.transform;
        // in the room's own frame the pose is S^-1 F S: same rotation, translation t_f + R o - o
        let trace = 0;
        for (let i = 0; i < 3; i += 1) for (let j = 0; j < 3; j += 1) trace += (found[i * 4 + j] ?? 0) * (rotation[i]?.[j] ?? 0);
        const rotationDeg = (Math.acos(Math.min(1, Math.max(-1, (trace - 1) / 2))) * 180) / Math.PI;
        expect(rotationDeg, method).toBeLessThanOrEqual(0.5);
        for (const axis of [0, 1, 2]) {
          const turned = [0, 1, 2].reduce((sum, c) => sum + (found[axis * 4 + c] ?? 0) * offset[c]!, 0);
          const inRoom = (found[axis * 4 + 3] ?? 0) + turned - offset[axis]!;
          expect(Math.abs(inRoom - (t[axis] ?? 0)), method).toBeLessThanOrEqual(0.05);
        }
      }
    },
  );

  native('refuses global+icp on a room next to its own 180 degree copy as SCN_REG_GLOBAL_AMBIGUOUS, document unchanged', async () => {
    const twin = roomCsv(33, (p) => [12 - p[0]!, -1 - p[1]!, p[2]!])
      .split('\n')
      .slice(1);
    const fixedCsv = [roomCsv(11, (p) => p), ...twin].join('\n');
    const rooms = await attachRooms(fixedCsv, roomCsv(22, inverse, partial));
    const result = execute(rooms.doc, 'compute_registration', { fixed: rooms.fixed, moving: rooms.moving, method: 'global+icp' }, ctx);
    expect(result.error?.code, result.summary).toBe('SCN_REG_GLOBAL_AMBIGUOUS');
    expect(result.document).toBe(rooms.doc);
    const global = (result.data as { global: { ambiguous: boolean; alternatives: number } }).global;
    expect(global.ambiguous && global.alternatives >= 1).toBe(true);
  });

  native('refuses two single pipes (no shared distinctive geometry) by name, document unchanged', async () => {
    const first = await attach(metres(), 'synthetic/cyl-a.csv');
    const second = await attach(first.doc, 'synthetic/cyl-b.csv');
    const result = execute(second.doc, 'compute_registration', { fixed: first.cloudId, moving: second.cloudId, method: 'global' }, ctx);
    expect(result.error?.code, result.summary).toBe('SCN_REG_GLOBAL_NO_MATCH');
    expect(result.document).toBe(second.doc);
  });
});
