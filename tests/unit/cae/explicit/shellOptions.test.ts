/** The shell options of set_explicit_controls (warping, thickness change, rounded edges) and the final shell thickness read back (RS-PHY19). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { buildExplicitArtifact, buildExplicitJob, explicitSummary, type ExplicitJob } from '@cae/index';
import { explicitErrors } from '@cae/explicit/model';
import { artifactStore, barModel, code, contextWith, data, must } from './support';

const model = barModel({ size: 5 });
const plate = must(model.doc, 'add_box', { size: [50, 50, 2], position: [-20, -20, -10], anchor: 'min' });
const plateId = plate.affected[0] ?? '';
let shellDoc = must(plate.document, 'assign_material', { materialName: 'steel_like', entityIds: [plateId] }).document;
shellDoc = must(shellDoc, 'set_part_idealization', { analysisId: model.analysisId, entityId: plateId }).document;
shellDoc = must(shellDoc, 'set_explicit_shell', { analysisId: model.analysisId, entityId: plateId, shell: true, points: 3 }).document;

const controls = {
  analysisId: model.analysisId,
  endTime: { value: 1e-4, unit: 's' },
  historyInterval: { value: 1e-6, unit: 's' },
  mesh: { kind: 'structured_hex', size: 10 },
};

function jobOf(extra: Record<string, unknown>): { job: ExplicitJob; doc: typeof shellDoc } {
  const doc = must(shellDoc, 'set_explicit_controls', { ...controls, ...extra }).document;
  const built = buildExplicitJob(doc, model.analysisId, null);
  if (!built.ok) throw new Error(built.message);
  return { job: built.job, doc };
}

function resultText(shellThickness?: unknown): string {
  return JSON.stringify({
    version: 1,
    termination: 'normal',
    message: '',
    cycles: 10,
    finalTime: 1e-4,
    minTimeStep: 1e-7,
    initialMass: 1,
    addedMass: 0,
    device: 'cpu',
    deterministic: true,
    energy: [[0, 1, 0, 0, 0, 0, 0]],
    walls: [],
    ...(shellThickness !== undefined ? { shellThickness } : {}),
  });
}

const elementCount = (job: ExplicitJob): number => (job.mesh.hex8.length + job.mesh.tet4.length) / 8 + job.mesh.shell4.length / 4;

describe('set_explicit_controls shell options', () => {
  it('stores the options set, leaves unset ones absent and replaces them on the next call', () => {
    const before = structuredClone(shellDoc);
    const on = must(shellDoc, 'set_explicit_controls', {
      ...controls,
      shellWarping: false,
      shellThicknessChange: true,
      shellRoundedEdges: true,
    });
    expect(shellDoc).toEqual(before);
    const spec = on.document.analysis?.cases[model.analysisId]?.explicit;
    expect(spec).toMatchObject({ shellWarping: false, shellThicknessChange: true, shellRoundedEdges: true });
    expect(on.summary).toContain('shell warping off, thickness change on, rounded edges on');
    const off = must(on.document, 'set_explicit_controls', controls);
    expect(off.summary).toContain('shell warping on (default), thickness change off (default), rounded edges off (default)');
    const kept = off.document.analysis?.cases[model.analysisId]?.explicit;
    expect(kept?.shellWarping).toBeUndefined();
    expect(kept?.shellThicknessChange).toBeUndefined();
    expect(kept?.shells).toBeDefined();
    expect(explicitErrors(JSON.parse(JSON.stringify(on.document)) as Record<string, unknown>)).toEqual([]);
  });

  it('notes that options on a case without shell parts wait for set_explicit_shell', () => {
    const solidOnly = must(model.doc, 'set_explicit_controls', { ...controls, shellThicknessChange: true });
    expect(solidOnly.summary).toContain('no shell parts yet: takes effect after set_explicit_shell');
    expect(must(model.doc, 'set_explicit_controls', controls).summary).not.toContain('shell ');
  });

  it('refuses non-boolean options and a malformed stored option fails the load check', () => {
    const rejected = execute(shellDoc, 'set_explicit_controls', { ...controls, shellThicknessChange: 'yes' });
    expect(rejected.document).toBe(shellDoc);
    expect(rejected.affected).toEqual([]);
    expect(code(rejected)).toBeDefined();
    const raw = JSON.parse(JSON.stringify(shellDoc)) as { analysis: { cases: Record<string, { explicit: Record<string, unknown> }> } };
    const spec = raw.analysis.cases[model.analysisId]?.explicit;
    if (spec === undefined) throw new Error('no spec');
    spec['shellRoundedEdges'] = 1;
    expect(explicitErrors(raw as unknown as Record<string, unknown>)).toEqual([
      `analysis.cases.${model.analysisId}.explicit: shellWarping / shellThicknessChange / shellRoundedEdges must be booleans`,
    ]);
  });
});

describe('final shell thickness read from result.json', () => {
  const { job, doc } = jobOf({ shellThicknessChange: true });
  const shells = job.mesh.shell4.length / 4;
  const fields = new Float64Array(7 * elementCount(job));
  const analysisCase = doc.analysis?.cases[model.analysisId];

  it('reports min / max t / t0 per shell part in the artifact and the summary', () => {
    const final = Array.from({ length: shells }, (_, shell) => (shell === 0 ? 1.5 : shell === 1 ? 2.2 : 2));
    const artifact = buildExplicitArtifact(job, resultText(final), fields, '0.1.0');
    if (typeof artifact === 'string') throw new Error(artifact);
    expect(artifact.shellThickness).toEqual({ [plateId]: { shells, minRatio: 0.75, maxRatio: 1.1 } });
    if (analysisCase === undefined) throw new Error('no case');
    const summary = explicitSummary(doc, analysisCase, artifact, 'h');
    if (typeof summary === 'string') throw new Error(summary);
    expect(summary.shellThickness).toEqual(artifact.shellThickness);
    const without = buildExplicitArtifact(job, resultText(), fields, '0.1.0');
    if (typeof without === 'string') throw new Error(without);
    expect(without.shellThickness).toBeUndefined();
  });

  it('analysis_report view explicit returns result.shellThickness for a recorded run', () => {
    const final = Array.from({ length: shells }, () => 1.5);
    const artifact = buildExplicitArtifact(job, resultText(final), fields, '0.1.0');
    if (typeof artifact === 'string') throw new Error(artifact);
    const store = artifactStore();
    const ctx = contextWith(store.port);
    const recorded = must(doc, 'record_explicit_results', { analysisId: model.analysisId, artifactHash: store.put(artifact) }, ctx);
    const report = must(recorded.document, 'analysis_report', { view: 'explicit', analysisId: model.analysisId }, ctx);
    const view = data<{ state: string; result: { shellThickness: Record<string, unknown> } }>(report);
    expect(view.state).toBe('solved');
    expect(view.result.shellThickness).toEqual({ [plateId]: { shells, minRatio: 0.75, maxRatio: 0.75 } });
  });

  it('refuses a malformed shellThickness and drops a damaged one from a stored artifact', () => {
    const bad: unknown[] = [
      'x',
      [1, 2],
      Array.from({ length: shells }, () => 5),
      Array.from({ length: shells }, () => 0),
      Array.from({ length: shells }, () => Number.NaN),
      {},
    ];
    for (const value of bad) expect(buildExplicitArtifact(job, resultText(value), fields, '0.1.0')).toContain('shellThickness');
    const good = buildExplicitArtifact(job, resultText(Array.from({ length: shells }, () => 2)), fields, '0.1.0');
    if (typeof good === 'string' || analysisCase === undefined) throw new Error('no artifact');
    const entry = (extra: Record<string, unknown>): unknown => ({ [plateId]: { shells: 2, minRatio: 1, maxRatio: 1, ...extra } });
    const hostileValues = [
      { [plateId]: { shells: 'a', minRatio: 1, maxRatio: 1 } },
      { [plateId]: null },
      {},
      'text',
      [1],
      entry({ shells: 1.5 }),
      entry({ minRatio: 1.2, maxRatio: 1.1 }),
      entry({ maxRatio: 2.5 }),
      { 'not-a-shell-part': { shells: 1, minRatio: 1, maxRatio: 1 } },
    ];
    for (const hostile of hostileValues) {
      const summary = explicitSummary(doc, analysisCase, { ...good, shellThickness: hostile as never }, 'h');
      if (typeof summary === 'string') throw new Error(summary);
      expect(summary.shellThickness).toBeUndefined();
    }
  });
});
