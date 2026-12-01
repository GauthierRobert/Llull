/**
 * STEP import quality gate: every pinned STEP file (quality/corpus.json) goes through the real
 * path an agent uses — the native exact kernel (`tessellate_step`, what the `import_step` tool runs) → `import_mesh` →
 * measure/check commands → save/load — and is compared with an independent OpenCascade reference
 * (quality/step_reference.py, plain OCP readers in Python, kept independent of llull's own reader). Synthetic entries
 * (quality/synthetic_step.py) are also compared with their ANALYTIC design (`intent-*` checks), which catches errors the
 * kernel and the OCCT reference share. Fails, never skips, when llull-kernel, CadQuery (reference) or the corpus is missing.
 *
 *   npm run quality:fetch && npm run quality:generate && npm run quality:step   # QUALITY_TIER=…
 *
 * @invariant a check id listed in an entry's `knownIssues` must FAIL (ratchet: fix ⇒ remove it)
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument, type Entity } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { DEFAULT_MESH_COLOR } from '@core/commands/exchange/importMesh';
import { serializeDocument } from '@core/commands/persistence/serialization';
import { defaultContext } from '@core/commands/context';
import { CADQUERY_PYTHON, probePython } from '../exchangeTestSupport';
import { createNativeTestKernel, nativeKernelBinary } from '../kernelTestSupport';
import { analyzeSoup, boxDistance, diagonal, unmatchedBoxes, type Box6 } from './meshQuality';

const ROOT = path.resolve(__dirname, '../../..');
const CORPUS_DIR = path.join(ROOT, '.cache', 'quality-corpus');
const TIERS = ['smoke', 'full', 'stress'] as const;
const TIER = (process.env['QUALITY_TIER'] ?? 'full') as (typeof TIERS)[number];
if (!TIERS.includes(TIER)) throw new Error(`QUALITY_TIER must be one of ${TIERS.join(', ')}`);

/** tessellate_step's default chordal tolerance (0.05 mm; the documents here are in mm). */
const CHORD = 0.05;
const MAX_VOLUME_ERROR = 0.015;
const MAX_BOX_ERROR = 0.005;
/** Covers inscribed-polygon shrinkage of curved faces; dropped geometry shows up far above it. */
const MAX_AREA_ERROR = 0.02;
const MAX_EDGE_DEFECT_RATIO = 0.001;
const MAX_DEGENERATE_RATIO = 0.01;

type CheckId =
  | 'imports'
  | 'mesh-integrity'
  | 'volume'
  | 'bounding-box'
  | 'part-placement'
  | 'surface-area'
  | 'colors'
  | 'part-names'
  | 'check-model'
  | 'save-load'
  | 'intent-geometry'
  | 'intent-names';

interface CorpusEntry {
  id: string;
  format: string;
  tier: (typeof TIERS)[number];
  description: string;
  source?: 'synthetic';
  knownIssues: CheckId[];
}

/** Analytic ground truth written by quality/synthetic_step.py (`<id>.expected.json`). */
interface Expected {
  solids: number;
  volume: number;
  volumeTolerance: number;
  bbox: Box6;
  bboxTolerance: number;
  partNames?: string[];
}

interface Reference {
  solids: number;
  /** Shells outside any solid; the closed ones are bodies too. */
  freeShells: number;
  closedShells: number;
  /** Total face area. */
  area: number;
  volume: number;
  solidBoxes: Box6[];
  /** null when the file has no faces (wires / points only). */
  faceBox: Box6 | null;
  colors: number;
  partNames: string[];
}

interface Imported {
  document: CadDocument;
  meshes: Entity[];
  /** Meshes made from open shells / loose faces (tessellate_step data.sheets): no reference solid box to match. */
  sheets: ReadonlySet<Entity>;
  importMs: number;
}

/** Sum of `mass_properties` over every imported body (NaN when a body cannot be measured). */
const totalVolume = (imported: Imported): number =>
  imported.meshes.reduce((total, mesh) => {
    const result = execute(imported.document, 'mass_properties', { entityId: mesh.id });
    return total + ((result.data as { volume?: number } | undefined)?.volume ?? NaN);
  }, 0);

const manifest = JSON.parse(readFileSync(path.join(ROOT, 'quality', 'corpus.json'), 'utf8')) as { files: CorpusEntry[] };
const entries = manifest.files.filter((entry) => entry.format === 'step' && TIERS.indexOf(entry.tier) <= TIERS.indexOf(TIER));
let kernel: ReturnType<typeof createNativeTestKernel> | null = null;
const kernelOnce = (): ReturnType<typeof createNativeTestKernel> => (kernel ??= createNativeTestKernel());
afterAll(() => kernel?.dispose());
const report: Record<string, Record<string, unknown>> = {};

function reference(file: string): Reference {
  const run = spawnSync(CADQUERY_PYTHON, [path.join(ROOT, 'quality', 'step_reference.py'), file], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 600_000,
  });
  if (run.status !== 0) throw new Error(`step_reference.py failed: ${run.stderr}`);
  return JSON.parse(run.stdout) as Reference;
}

function soupOf(entity: Entity): readonly number[] {
  return entity.kind === 'mesh' ? entity.mesh.positions : [];
}

/**
 * A known issue must still fail its assertions; a crash while loading only counts as the known
 * failure when `imports` itself is known (otherwise it is reported, never absorbed).
 */
function check(entry: CorpusEntry, id: CheckId, load: () => Promise<unknown>, body: () => void | Promise<void>): void {
  if (!entry.knownIssues.includes(id)) {
    it(id, body, 600_000);
    return;
  }
  it(`${id} (known issue)`, async () => {
    if (!entry.knownIssues.includes('imports')) await load();
    let failed = false;
    try {
      await body();
    } catch {
      failed = true;
    }
    expect(failed, `${id} passes now: remove it from knownIssues in quality/corpus.json`).toBe(true);
  }, 600_000);
}

// Documents from an earlier run must never reach the display gate.
beforeAll(() => rmSync(path.join(CORPUS_DIR, 'docs'), { recursive: true, force: true }));

describe('quality gate prerequisites', () => {
  it('llull-kernel is built (cargo build --release in solver/) and CadQuery is available to the OCP reference (pip install -r server/python/requirements.txt)', () => {
    expect(nativeKernelBinary).not.toBeNull();
    expect(probePython(CADQUERY_PYTHON).cadquery).not.toBeNull();
  });
  it('the corpus is downloaded (npm run quality:fetch) and generated (quality:generate)', () => {
    expect(entries.length).toBeGreaterThan(0);
    const missing = entries.filter(
      (e) =>
        !existsSync(path.join(CORPUS_DIR, `${e.id}.step`)) ||
        (e.source === 'synthetic' && !existsSync(path.join(CORPUS_DIR, `${e.id}.expected.json`))),
    );
    expect(missing.map((e) => e.id)).toEqual([]);
  });
});

describe.each(entries)('STEP $id — $description', (entry) => {
  const file = path.join(CORPUS_DIR, `${entry.id}.step`);
  let ref: Reference | null = null;
  let imported: Promise<Imported> | null = null;
  const metrics: Record<string, unknown> = { tier: entry.tier };
  report[entry.id] = metrics;

  async function importOnce(): Promise<Imported> {
    const started = Date.now();
    const read = execute(
      createEmptyDocument(),
      'tessellate_step',
      { stepBase64: readFileSync(file).toString('base64') },
      { ...defaultContext(), kernel: kernelOnce() },
    );
    const data = read.data as { bodies: Array<{ solid: number }>; sheets: number[] } | undefined;
    if (data === undefined) throw new Error(read.summary);
    const bodies = data.bodies;
    const importMs = Date.now() - started;
    const result = execute(createEmptyDocument(), 'import_mesh', { bodies });
    const meshes = result.affected.map((id) => result.document.entities[id] as Entity);
    const sheets = new Set(meshes.filter((_, index) => data.sheets.includes(bodies[index]?.solid ?? 0)));
    Object.assign(metrics, { importMs, bodies: meshes.length, sheetBodies: sheets.size, summary: `${read.summary} ${result.summary}` });
    return { document: result.document, meshes, sheets, importMs };
  }

  /** Reference + import run once per file; a failed import is cached, not retried per check. */
  async function load(): Promise<{ ref: Reference; imported: Imported }> {
    ref ??= reference(file);
    imported ??= importOnce();
    return { ref, imported: await imported };
  }

  check(entry, 'imports', load, async () => {
    const { ref: r, imported: i } = await load();
    expect(i.meshes.length).toBeGreaterThan(0);
    if (r.solids > 0) {
      expect(i.meshes.length, 'solids + closed shells').toBeGreaterThanOrEqual(r.solids + r.closedShells);
    }
  });

  check(entry, 'mesh-integrity', load, async () => {
    const { ref: r, imported: i } = await load();
    const reports = i.meshes.map((mesh) => analyzeSoup(soupOf(mesh)));
    const sum = (key: 'triangles' | 'edges' | 'boundaryEdges' | 'nonManifoldEdges'): number =>
      reports.reduce((total, mesh) => total + mesh[key], 0);
    const degenerate = reports.reduce((total, mesh) => total + mesh.degenerateTriangles, 0);
    const edgeDefects = sum('boundaryEdges') + sum('nonManifoldEdges');
    Object.assign(metrics, { triangles: sum('triangles'), edgeDefects, degenerate });
    expect(reports.every((mesh) => mesh.nonFiniteValues === 0)).toBe(true);
    expect(degenerate / sum('triangles')).toBeLessThanOrEqual(MAX_DEGENERATE_RATIO);
    if (r.solids === 0) return; // surface model: open shells are expected
    expect(edgeDefects / sum('edges')).toBeLessThanOrEqual(MAX_EDGE_DEFECT_RATIO);
    const inverted = i.meshes.filter((_, index) => (reports[index]?.signedVolume ?? 0) <= 0);
    expect(inverted.map((mesh) => mesh.id)).toEqual([]);
  });

  check(entry, 'volume', load, async () => {
    const { ref: r, imported: i } = await load();
    if (r.solids === 0) return;
    const volume = totalVolume(i);
    const error = Math.abs(volume - Math.abs(r.volume)) / Math.abs(r.volume);
    metrics['volumeError'] = error;
    expect(error).toBeLessThanOrEqual(MAX_VOLUME_ERROR);
  });

  check(entry, 'bounding-box', load, async () => {
    const { ref: r, imported: i } = await load();
    if (r.faceBox === null) throw new Error('reference: the file has no faces');
    const faceBox = r.faceBox;
    const data = execute(i.document, 'measure_bounding_box', {}).data as { min: [number, number, number]; max: [number, number, number] };
    const box: Box6 = [...data.min, ...data.max];
    const error = boxDistance(box, faceBox) / diagonal(faceBox);
    metrics['boxError'] = error;
    expect(boxDistance(box, faceBox)).toBeLessThanOrEqual(MAX_BOX_ERROR * diagonal(faceBox) + 2 * CHORD);
  });

  check(entry, 'part-placement', load, async () => {
    const { ref: r, imported: i } = await load();
    // Sheet bodies (open shells, loose faces) have no reference solid box; placement needs ≥ 2 solid bodies.
    if (r.solids === 0 || r.solids + r.closedShells < 2) return;
    const solids = i.meshes.filter((mesh) => !i.sheets.has(mesh));
    const boxes = solids.map((mesh) => analyzeSoup(soupOf(mesh)).box);
    const misplaced = unmatchedBoxes(boxes, r.solidBoxes, MAX_BOX_ERROR, 2 * CHORD);
    expect(misplaced.map((index) => solids[index]?.name ?? index)).toEqual([]);
  });

  check(entry, 'surface-area', load, async () => {
    const { ref: r, imported: i } = await load();
    const area = i.meshes.reduce((total, mesh) => total + analyzeSoup(soupOf(mesh)).area, 0);
    const error = Math.abs(area - r.area) / r.area;
    metrics['areaError'] = error;
    expect(error, 'imported surface area vs every face of the file').toBeLessThanOrEqual(MAX_AREA_ERROR);
  });

  check(entry, 'colors', load, async () => {
    const { ref: r, imported: i } = await load();
    if (r.colors === 0) return;
    const colored = i.meshes.filter((mesh) => mesh.color.toLowerCase() !== DEFAULT_MESH_COLOR);
    expect(colored.length, `the file defines ${r.colors} colour(s)`).toBeGreaterThan(0);
  });

  check(entry, 'part-names', load, async () => {
    const { ref: r, imported: i } = await load();
    if (r.solids < 2 || r.partNames.length === 0) return;
    const names = i.meshes.map((mesh) => mesh.name ?? '');
    expect(
      names.filter((name) => r.partNames.includes(name)),
      `parts: ${r.partNames.join(', ')}`,
    ).not.toEqual([]);
  });

  check(entry, 'check-model', load, async () => {
    const { imported: i } = await load();
    const data = execute(i.document, 'check_model', {}).data as { ok: boolean; issues: unknown[] };
    expect(data.issues.filter((issue) => (issue as { severity: string }).severity === 'error')).toEqual([]);
  });

  check(entry, 'save-load', load, async () => {
    const { imported: i } = await load();
    const json = serializeDocument(i.document);
    const reloaded = execute(createEmptyDocument(), 'load_document', { json }).document;
    expect(i.meshes.length).toBeGreaterThan(0);
    expect(reloaded.order).toEqual(i.document.order);
    for (const mesh of i.meshes) {
      const copy = reloaded.entities[mesh.id];
      expect(copy === undefined ? null : soupOf(copy), mesh.id).toEqual(soupOf(mesh));
    }
    mkdirSync(path.join(CORPUS_DIR, 'docs'), { recursive: true });
    writeFileSync(path.join(CORPUS_DIR, 'docs', `${entry.id}.llull.json`), json);
    metrics['documentBytes'] = json.length;
  });

  if (entry.source !== 'synthetic') return;
  const expected = (): Expected => JSON.parse(readFileSync(path.join(CORPUS_DIR, `${entry.id}.expected.json`), 'utf8')) as Expected;

  check(entry, 'intent-geometry', load, async () => {
    const { imported: i } = await load();
    const design = expected();
    expect(i.meshes.length, 'bodies').toBe(design.solids);
    const volume = totalVolume(i);
    const volumeError = Math.abs(volume - design.volume) / design.volume;
    const data = execute(i.document, 'measure_bounding_box', {}).data as { min: [number, number, number]; max: [number, number, number] };
    const boxError = boxDistance([...data.min, ...data.max], design.bbox);
    Object.assign(metrics, { intentVolumeError: volumeError, intentBoxError: boxError });
    expect(volumeError, 'volume vs design').toBeLessThanOrEqual(design.volumeTolerance);
    expect(boxError, 'bbox vs design (mm)').toBeLessThanOrEqual(design.bboxTolerance + 2 * CHORD);
  });

  check(entry, 'intent-names', load, async () => {
    const { imported: i } = await load();
    const names = new Set(i.meshes.map((mesh) => mesh.name ?? ''));
    const lost = (expected().partNames ?? []).filter((name) => !names.has(name));
    expect(lost, `imported names: ${[...names].slice(0, 8).join(', ')}`).toEqual([]);
  });
});

afterAll(() => {
  mkdirSync(path.join(CORPUS_DIR, 'reports'), { recursive: true });
  writeFileSync(path.join(CORPUS_DIR, 'reports', 'step-import.json'), JSON.stringify({ tier: TIER, files: report }, null, 2));
});
