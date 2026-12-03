/**
 * Beam section forces (`fea_beam_forces`): synthetic .dat integration-point tables built from a known section field (uniform N / V1 / V2 / T and linear moments, in
 * the section axes of a box 100 x 10 x 20: axis +x, 1-axis +z, 2-axis -y) are integrated back, for B32 rect, B31 rect and B32 circ; refusals and the deck lines.
 * The real CalculiX run against closed forms is `server/tests/feaBeamForces.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { endsByStatics } from '@cae/beam/forceEnds';
import { beamSectionForces } from '@cae/beam/sectionForces';
import { extractBeamSections } from '@cae/beam/sectionMeans';
import { sectionRule } from '@cae/beam/sectionRule';
import { buildDeckContext } from '@cae/decks/context';
import { writeInp } from '@cae/decks/inpWriter';
import { analysisInputHash } from '@cae/hash/inputHash';
import { meshSummary, resultsSummary } from '@cae/results/summary';
import { barDocument, beamMeshOf, must, supportsAndLoad } from './beamFixtures';
import { hashOf, portOf } from './deckFixtures';

type Six = readonly number[];
/** Section field of an element: N, V1, V2, T and the moments at the element start (M1, M2) with their slopes dM1/dx = V2, dM2/dx = -V1. */
interface Field {
  readonly n: number;
  readonly v1: number;
  readonly v2: number;
  readonly t: number;
  readonly m1: number;
  readonly m2: number;
}

const SELECT = { step: 1, loadCase: 'LC1' } as const;
const GAUSS3 = Math.sqrt(0.6);
const STATIONS: Record<'B31' | 'B32', readonly number[]> = { B31: [-Math.sqrt(1 / 3), Math.sqrt(1 / 3)], B32: [-GAUSS3, 0, GAUSS3] };

interface Built {
  readonly doc: CadDocument;
  readonly analysisId: string;
  readonly mesh: FeMeshArtifact;
  readonly printed: FeResultsArtifact;
  readonly results: FeResultsArtifact;
}

/**
 * Stress tensor (global axes) at a section point (u along +z, v along -y) of the section field: sigma_xx from N and the moments (the area / inertia of the RULE, so the
 * integral is exact), shear sxy = -tau_v, sxz = tau_u.
 */
function tableOf(doc: CadDocument, analysisId: string, mesh: FeMeshArtifact, field: (x: number) => Field): FeResultsArtifact {
  const parts = beamMeshOf(doc, analysisId);
  const idealization = doc.analysis?.cases[analysisId]?.parts[Object.keys(doc.analysis?.cases[analysisId]?.parts ?? {})[0] ?? ''];
  if (idealization?.kind !== 'beam') throw new Error('no beam');
  const block = parts.mesh.blocks[0];
  if (block === undefined) throw new Error('no block');
  const rule = sectionRule(idealization.section, block.type === 'B31' ? 'B31' : 'B32');
  if (rule === null)
    return {
      kind: 'fe_results',
      meshHash: hashOf(mesh),
      inputHash: '',
      solver: 'CalculiX',
      solverVersion: '2.21',
      steps: [{ step: 1, time: 1, fields: {} }],
      dat: { tables: [] },
    };
  const area = rule.reduce((sum, point) => sum + point.weight, 0);
  const inertiaV = rule.reduce((sum, point) => sum + point.weight * point.v * point.v, 0);
  const inertiaU = rule.reduce((sum, point) => sum + point.weight * point.u * point.u, 0);
  const polar = inertiaU + inertiaV;
  const set = (buildDeckContext(doc, analysisId, mesh)?.elset ?? ((id: string) => id))(block.entityId).toUpperCase();
  const stress: number[][] = [];
  const places: number[][] = [];
  const type = block.type === 'B31' ? 'B31' : 'B32';
  const at = new Map(mesh.nodes.map(([id, x]) => [id, x]));
  for (const row of block.elements) {
    const [x1, x2] = [at.get(row[1] ?? -1) ?? 0, at.get(row.at(-1) ?? -1) ?? 0];
    let ip = 0;
    for (const station of STATIONS[type]) {
      const x = (x1 + x2) / 2 + (station * (x2 - x1)) / 2;
      const f = field(x);
      const [m1, m2] = [f.m1, f.m2];
      for (const point of rule) {
        ip += 1;
        const sigma = f.n / area + (m1 * point.v) / inertiaV - (m2 * point.u) / inertiaU;
        const tauU = f.v1 / area - (f.t * point.v) / polar;
        const tauV = f.v2 / area + (f.t * point.u) / polar;
        stress.push([row[0] ?? 0, ip, sigma, 0, 0, -tauV, tauU, 0]);
        places.push([row[0] ?? 0, ip, x, 5 - point.v, 10 + point.u]);
      }
    }
  }
  const header = (name: string): string => `${name} for set ${set} and time  0.1000000E+01`;
  return {
    kind: 'fe_results',
    meshHash: hashOf(mesh),
    inputHash: analysisInputHash(doc, analysisId, 'full'),
    solver: 'CalculiX',
    solverVersion: '2.21',
    steps: [{ step: 1, time: 1, fields: {} }],
    dat: {
      tables: [
        { title: header('stresses (elem, integ.pnt.,sxx,syy,szz,sxy,sxz,syz)'), time: 1, rows: stress },
        { title: header('global coordinates (elem, integ.pnt.,x,y,z)'), time: 1, rows: places },
      ],
    },
  };
}

/** Section sections extracted as the solve path does it: the printed tables become stored element means and leave the `dat`. */
function withSections(doc: CadDocument, analysisId: string, mesh: FeMeshArtifact, printed: FeResultsArtifact): FeResultsArtifact {
  const extracted = extractBeamSections(doc, analysisId, mesh, printed.steps, printed.dat ?? { tables: [] });
  return { ...printed, dat: extracted.dat, ...(extracted.sections === undefined ? {} : { beamSections: extracted.sections }) };
}

function build(
  options: Record<string, unknown>,
  order: 1 | 2,
  field: (x: number) => Field,
  extra: (doc: CadDocument, bar: { analysisId: string; barId: string }) => CadDocument = (doc) => doc,
): Built {
  const bar = barDocument(options);
  let doc = supportsAndLoad(bar.doc, bar.analysisId, bar.barId);
  doc = extra(doc, bar);
  doc = must(doc, 'set_mesh_controls', { analysisId: bar.analysisId, globalSize: 25, order });
  const { mesh } = beamMeshOf(doc, bar.analysisId);
  const printed = tableOf(doc, bar.analysisId, mesh, field);
  return { doc, analysisId: bar.analysisId, mesh, printed, results: withSections(doc, bar.analysisId, mesh, printed) };
}

const inpText = (doc: CadDocument, analysisId: string, mesh: FeMeshArtifact): string => {
  const written = writeInp(doc, analysisId, mesh);
  if ('code' in written) throw new Error(written.message);
  return written.text;
};

const close = (actual: Six, expected: Six, tolerance = 1e-9): void => {
  expect(actual).toHaveLength(6);
  expected.forEach((value, index) => expect(Math.abs((actual[index] ?? 0) - value)).toBeLessThan(tolerance * Math.max(1, Math.abs(value))));
};

/** Constant N, V1, V2, T; moments linear along x with the equilibrium slopes (M1' = V2, M2' = -V1), the section field at the element MID. */
const linear =
  (n: number, v1: number, v2: number, t: number, m1At0: number, m2At0: number) =>
  (x: number): Field => ({ n, v1, v2, t, m1: m1At0 + v2 * x, m2: m2At0 - v1 * x });

describe('beam section forces from integration-point tables', () => {
  it('recovers N, V1, V2, T and the end moments of every B32 rect element (ends by equilibrium: M1(x) = M1(0) + V2 x, M2(x) = M2(0) - V1 x)', () => {
    const { doc, analysisId, mesh, results } = build({}, 2, linear(100, 30, -20, 500, 1000, 7000));
    const found = beamSectionForces(doc, analysisId, mesh, results, SELECT, undefined);
    if ('code' in found) throw new Error(found.message);
    expect(found.elements).toHaveLength(4);
    found.elements.forEach((element, index) => {
      const [x0, x1] = [index * 25, (index + 1) * 25];
      close(element.start, [100, 30, -20, 500, 1000 - 20 * x0, 7000 - 30 * x0], 1e-9);
      close(element.end, [100, 30, -20, 500, 1000 - 20 * x1, 7000 - 30 * x1], 1e-9);
    });
    expect(found.frames[0]).toMatchObject({ axis: [1, 0, 0], axis1: [0, 0, 1], axis2: [0, -1, 0] });
    expect(found.skipped).toEqual([]);
  });

  it('stores only the element means: the printed beam tables leave the dat, other tables stay, a case without beams returns the dat unchanged', () => {
    const { doc, analysisId, mesh, printed, results } = build({}, 2, linear(1, 0, 0, 0, 0, 0));
    expect(printed.dat?.tables).toHaveLength(2);
    expect(results.dat?.tables).toEqual([]);
    expect(results.beamSections?.steps[0]?.elements).toHaveLength(4);
    expect(results.beamSections?.skipped).toEqual([]);
    const other = { title: 'forces (fx,fy,fz) for set XMAX and time  0.1000000E+01', time: 1, rows: [[1, 2, 3, 4]] };
    const mixed = extractBeamSections(doc, analysisId, mesh, printed.steps, { tables: [...(printed.dat?.tables ?? []), other] });
    expect(mixed.dat.tables).toEqual([other]);
    const solid = barDocument(null);
    const dat = { tables: [other] };
    expect(extractBeamSections(solid.doc, solid.analysisId, mesh, printed.steps, dat)).toEqual({ dat });
  });

  it('integrates a B31 rect (2 x 2 points, 2 stations) and a B32 circ (isoparametric weights) the same way', () => {
    const field = linear(-50, 12, 8, 90, 300, -400);
    const rect = build({}, 1, field);
    const a = beamSectionForces(rect.doc, rect.analysisId, rect.mesh, rect.results, SELECT, undefined);
    if ('code' in a) throw new Error(a.message);
    expect(a.elements).toHaveLength(4);
    close(a.elements[3]?.end ?? [], [-50, 12, 8, 90, 300 + 8 * 100, -400 - 12 * 100], 1e-9);
    const circ = build({ beamSection: { kind: 'circ', diameter: 8 } }, 2, field);
    const b = beamSectionForces(circ.doc, circ.analysisId, circ.mesh, circ.results, SELECT, undefined);
    if ('code' in b) throw new Error(b.message);
    close(b.elements[0]?.start ?? [], [-50, 12, 8, 90, 300, -400], 1e-9);
  });

  it('the circ rule has the isoparametric area of its 8 section nodes (1.18 % under the circle), the rect rule the rectangle', () => {
    const circ = sectionRule({ kind: 'circ', diameter: 40 }, 'B32') ?? [];
    expect(circ).toHaveLength(9);
    const area = circ.reduce((sum, point) => sum + point.weight, 0);
    expect(area).toBeCloseTo(1241.8278, 3);
    expect(area / (Math.PI * 400)).toBeGreaterThan(0.988);
    expect(area / (Math.PI * 400)).toBeLessThan(0.989);
    expect((sectionRule({ kind: 'rect', width: 40, height: 20 }, 'B32') ?? []).reduce((sum, point) => sum + point.weight, 0)).toBeCloseTo(
      800,
      9,
    );
    expect((sectionRule({ kind: 'rect', width: 40, height: 20 }, 'B31') ?? []).reduce((sum, point) => sum + point.weight, 0)).toBeCloseTo(
      800,
      9,
    );
    expect(sectionRule({ kind: 'circ', diameter: 40 }, 'B31')).toBeNull();
    expect(sectionRule({ kind: 'pipe', outerDiameter: 40, wallThickness: 3 }, 'B32')).toBeNull();
  });

  it('refuses by name: no printed tables, an unknown part, a pipe part, a layout that is not the Gauss one, no beam in the case', () => {
    const { doc, analysisId, mesh, results, printed } = build({}, 2, linear(1, 0, 0, 0, 0, 0));
    const part = Object.keys(doc.analysis?.cases[analysisId]?.parts ?? {})[0] ?? '';
    const bare: FeResultsArtifact = { ...results };
    delete (bare as { beamSections?: unknown }).beamSections;
    expect(beamSectionForces(doc, analysisId, mesh, bare, SELECT, undefined)).toMatchObject({ code: 'FEA_BEAM_FORCES_UNAVAILABLE' });
    expect(beamSectionForces(doc, analysisId, mesh, results, SELECT, 'nope')).toMatchObject({ code: 'FEA_BEAM_FORCES_UNAVAILABLE' });
    expect(beamSectionForces(doc, analysisId, mesh, results, { step: 2, loadCase: 'LC1' }, part)).toMatchObject({
      code: 'FEA_BEAM_FORCES_UNAVAILABLE',
    });
    const shortPrinted = {
      ...printed,
      dat: { tables: (printed.dat?.tables ?? []).map((table) => ({ ...table, rows: table.rows.slice(1) })) },
    };
    const short = withSections(doc, analysisId, mesh, shortPrinted);
    const layout = beamSectionForces(doc, analysisId, mesh, short, SELECT, undefined);
    expect('code' in layout && layout.message).toContain('Gauss layout');
    const pipe = build({ beamSection: { kind: 'pipe', outerDiameter: 8, wallThickness: 1 } }, 2, linear(1, 0, 0, 0, 0, 0));
    const refused = beamSectionForces(pipe.doc, pipe.analysisId, pipe.mesh, pipe.results, SELECT, undefined);
    expect(refused).toMatchObject({ code: 'FEA_BEAM_FORCES_UNAVAILABLE' });
    expect('message' in refused && refused.message).toContain('pipe');
    const solid = barDocument(null);
    expect(beamSectionForces(solid.doc, solid.analysisId, mesh, results, SELECT, undefined)).toMatchObject({
      code: 'FEA_BEAM_FORCES_UNAVAILABLE',
    });
  });

  it('prints S and COORD of every rect / circ beam part in the static step only (a pipe part and a modal case add nothing)', () => {
    const { doc, analysisId, mesh } = build({}, 2, linear(1, 0, 0, 0, 0, 0));
    expect(inpText(doc, analysisId, mesh)).toMatch(/\*EL PRINT, ELSET=P_\w+\nS, COORD\n/);
    const pipe = build({ beamSection: { kind: 'pipe', outerDiameter: 8, wallThickness: 1 } }, 2, linear(1, 0, 0, 0, 0, 0));
    expect(inpText(pipe.doc, pipe.analysisId, pipe.mesh)).not.toContain('*EL PRINT');
    const modal = barDocument({}, 'modal');
    const modalMesh = beamMeshOf(modal.doc, modal.analysisId).mesh;
    expect(inpText(modal.doc, modal.analysisId, modalMesh)).not.toContain('S, COORD');
  });
});

/** Analytic section field of an element of length L with a body force q, a point force P and a point moment at a = L / 2: F(t) = F0 - q t - P [t > a], M' = (0, V2, -V1), M jumps by -Mext. */
function analyticEnds(
  length: number,
  low: SectionTuple,
  q: readonly number[],
  P: readonly number[],
  Mext: readonly number[],
): { mean: number[]; start: number[]; end: number[] } {
  const a = length / 2;
  const steps = 20000;
  const at = (t: number): number[] => {
    const F = [0, 1, 2].map((k) => (low[k] as number) - (q[k] as number) * t - (t > a ? (P[k] as number) : 0));
    return F;
  };
  // numeric integration of M' and means (midpoint rule on a fine grid)
  let m1 = low[4];
  let m2 = low[5];
  const sums = { f: [0, 0, 0], m: [0, 0, 0] };
  let t3 = low[3];
  const startM = [low[3], low[4], low[5]];
  const dt = length / steps;
  for (let i = 0; i < steps; i++) {
    const t = (i + 0.5) * dt;
    const F = at(t);
    if (t > a && t - dt <= a) {
      t3 -= Mext[0] as number;
      m1 -= Mext[1] as number;
      m2 -= Mext[2] as number;
    }
    m1 += (F[2] as number) * dt;
    m2 -= (F[1] as number) * dt;
    sums.f = sums.f.map((value, k) => value + (F[k] as number)) as number[];
    sums.m = [(sums.m[0] as number) + t3, (sums.m[1] as number) + m1, (sums.m[2] as number) + m2];
  }
  const F0 = at(0);
  const F1 = at(length - 1e-12);
  const mean = [...sums.f.map((value) => value / steps), ...sums.m.map((value) => value / steps)];
  return { mean, start: [...F0, ...startM], end: [...F1, t3, m1, m2] };
}

type SectionTuple = readonly [number, number, number, number, number, number];

describe('end values by statics', () => {
  it('reproduce an analytic element with a body force, a point force and a point moment at its mid node from its mean alone', () => {
    const length = 25;
    const low: SectionTuple = [10, 400, -250, 30, 5000, -7000];
    const q = [0.5, -1.25, 2];
    const P = [7, -900, 300];
    const M = [11, 40, -60];
    const truth = analyticEnds(length, low, q, P, M);
    const found = endsByStatics(truth.mean as unknown as SectionTuple, length, {
      body: [q[0] as number, q[1] as number, q[2] as number],
      points: [
        {
          a: length / 2,
          force: [P[0] as number, P[1] as number, P[2] as number],
          moment: [M[0] as number, M[1] as number, M[2] as number],
        },
      ],
    });
    const scale = 1e-3;
    truth.start.forEach((value, index) =>
      expect(Math.abs((found.low[index] as number) - value)).toBeLessThan(scale * Math.max(1, Math.abs(value))),
    );
    truth.end.forEach((value, index) =>
      expect(Math.abs((found.high[index] as number) - value)).toBeLessThan(scale * Math.max(1, Math.abs(value))),
    );
  });

  it('without inner loads the ends are the mean moved by the slope: F constant, M = mean -+ (0, V2, -V1) L / 2', () => {
    const found = endsByStatics([1, 2, 3, 4, 5, 6], 10, { body: [0, 0, 0], points: [] });
    expect(found.low).toEqual([1, 2, 3, 4, 5 - 15, 6 + 10]);
    expect(found.high).toEqual([1, 2, 3, 4, 5 + 15, 6 - 10]);
  });
});

describe('beam section forces with loads inside the element (mid node point load, gravity, a held mid node)', () => {
  const field = linear(0, 100, 0, 0, 0, 0);
  const midLoad = (doc: CadDocument, bar: { analysisId: string; barId: string }): CadDocument =>
    must(doc, 'add_fea_load', {
      analysisId: bar.analysisId,
      name: 'mid',
      kind: 'force',
      vector: [0, 0, -60],
      target: { entityId: bar.barId, pointsNear: [[12.5, 5, 10]] },
    });

  it('a force on a mid node splits the element: V jumps by -P at the node (P = -60 along the 1-axis +z): V1 = mean - 30 at the start and mean + 30 at the end', () => {
    const { doc, analysisId, mesh, results } = build({}, 2, field, midLoad);
    const found = beamSectionForces(doc, analysisId, mesh, results, SELECT, undefined);
    if ('code' in found) throw new Error(found.message);
    expect(found.elements[0]?.start[1]).toBeCloseTo(100 - 30, 6);
    expect(found.elements[0]?.end[1]).toBeCloseTo(100 + 30, 6);
    expect(found.elements[0]?.endsUnreliable).toBeUndefined();
    expect(found.elements[1]?.start[1]).toBeCloseTo(100, 6);
  });

  it('gravity adds rho A g to every element: V = mean +- q L / 2 with q = 7.85e-9 t/mm3 x 200 mm2 x 9810 mm/s2', () => {
    const { doc, analysisId, mesh, results } = build({}, 2, field, (next, bar) =>
      must(next, 'add_fea_load', { analysisId: bar.analysisId, name: 'g', kind: 'gravity', vector: [0, 0, -9810] }),
    );
    const found = beamSectionForces(doc, analysisId, mesh, results, SELECT, undefined);
    if ('code' in found) throw new Error(found.message);
    const q = 7.85e-9 * 200 * 9810;
    // the 1-axis is +z and gravity is -z: q1 = -q; F_low = mean + q L / 2 reads mean - q L / 2 for q1 < 0
    expect(found.elements[0]?.start[1]).toBeCloseTo(100 - (q * 25) / 2, 6);
    expect(found.elements[0]?.end[1]).toBeCloseTo(100 + (q * 25) / 2, 6);
  });

  it('a per-length load is distributed on every element, not lumped on the nodes: V = mean -+ q L / 2 (q = -1 N/mm along the 1-axis +z), no jump at the mid node', () => {
    const { doc, analysisId, mesh, results } = build({}, 2, field, (next, bar) =>
      must(next, 'add_fea_load', {
        analysisId: bar.analysisId,
        name: 'q',
        kind: 'force',
        distribution: 'per_length',
        vector: [0, 0, -1],
        target: { entityId: bar.barId, pointsNear: [[0, 5, 10]] },
      }),
    );
    const found = beamSectionForces(doc, analysisId, mesh, results, SELECT, undefined);
    if ('code' in found) throw new Error(found.message);
    for (const element of found.elements) {
      expect(element.start[1]).toBeCloseTo(100 - 12.5, 9);
      expect(element.end[1]).toBeCloseTo(100 + 12.5, 9);
      expect(element.endsUnreliable).toBeUndefined();
    }
  });

  it('a mid node held by a support carries an unknown reaction: the element is flagged and keeps the mean with the slope', () => {
    const { doc, analysisId, mesh, results } = build({}, 2, field, (next, bar) =>
      must(next, 'add_fea_constraint', {
        analysisId: bar.analysisId,
        name: 'pin',
        kind: 'pinned',
        target: { entityId: bar.barId, pointsNear: [[12.5, 5, 10]] },
      }),
    );
    const found = beamSectionForces(doc, analysisId, mesh, results, SELECT, undefined);
    if ('code' in found) throw new Error(found.message);
    expect(found.elements[0]?.endsUnreliable).toContain('held by a support');
    expect(found.elements[0]?.start[1]).toBeCloseTo(100, 9);
    expect(found.elements[1]?.endsUnreliable).toBeUndefined();
  });
});

describe('fea_beam_forces (command)', () => {
  const solved = (): { doc: CadDocument; analysisId: string; ctx: ReturnType<typeof defaultContext> } => {
    const built = build({}, 2, linear(100, 30, -20, 500, 1000, 7000));
    const ctx = { ...defaultContext(), feaArtifacts: portOf(built.mesh, built.results) };
    const meshed = execute(
      built.doc,
      'record_fe_mesh',
      { analysisId: built.analysisId, summary: meshSummary(built.mesh, hashOf(built.mesh)) },
      ctx,
    ).document;
    const recorded = execute(
      meshed,
      'record_fea_results',
      { analysisId: built.analysisId, summary: resultsSummary(meshed, built.analysisId, built.mesh, built.results, hashOf(built.results)) },
      ctx,
    );
    return { doc: recorded.document, analysisId: built.analysisId, ctx };
  };

  it('returns the elements with units, frames and extremes; read-only and pure', () => {
    const { doc, analysisId, ctx } = solved();
    const before = JSON.stringify(doc);
    const result = execute(doc, 'fea_beam_forces', { analysisId, limit: 2 }, ctx);
    expect(result.rejected).not.toBe(true);
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    const data = result.data as unknown as {
      forceUnit: string;
      momentUnit: string;
      components: string[];
      elements: unknown[];
      extremes: Record<string, { value: number; element: number }>;
    };
    expect(data).toMatchObject({ forceUnit: 'N', momentUnit: 'N*mm', components: ['N', 'V1', 'V2', 'T', 'M1', 'M2'] });
    expect(data.elements).toHaveLength(2);
    expect(data.extremes['N']?.value).toBeCloseTo(100, 9);
    expect(result.summary).toContain('4 beam element(s) of 1 part(s)');
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('refuses an unknown analysis, an unsolved one, an unknown load case and a part that is not a beam', () => {
    const { doc, analysisId, ctx } = solved();
    expect(execute(doc, 'fea_beam_forces', { analysisId: 'nope' }, ctx).summary).toContain('FEA_ANALYSIS_NOT_FOUND');
    const bar = barDocument({});
    expect(execute(bar.doc, 'fea_beam_forces', { analysisId: bar.analysisId }, ctx).summary).toContain('FEA_RESULTS_MISSING');
    expect(execute(doc, 'fea_beam_forces', { analysisId, loadCase: 'nope' }, ctx).summary).toContain("no load case 'nope'");
    expect(execute(doc, 'fea_beam_forces', { analysisId, entityId: 'nope' }, ctx).summary).toContain('FEA_BEAM_FORCES_UNAVAILABLE');
  });
});
