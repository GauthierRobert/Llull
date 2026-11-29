/** PHY-16 M4 process_report: set-up, layers, findings, stored phases, probe readings, beam curvature fit, overhang of the built parts, refusals, purity. */
import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { fitCurvature } from '@cae/process/curvature';
import { curvatureRows, phaseRows } from '@cae/process/reportSections';
import { amResultSets } from '@cae/process/results';
import { evaluateProbes } from '@cae/results/probes';
import { caseOf } from '@cae/shared/access';
import { amBar, amFrd, must, solveBar, STRAIN, type AmBar } from './support';

const KAPPA_BUILD = 0.002;
const KAPPA_CUT = 0.01;
const XS = [0, 1, 2, 3, 4];

/** A bar whose tip bends like a parabola along x: u_z = kappa x^2 / 2, one probe per integer x on the plate surface (y = 1, z = 0). */
const probedBar = (): { bar: AmBar; probes: string[]; doc: CadDocument } => {
  const bar = amBar({ release: true });
  let doc = bar.doc;
  const probes = XS.map((x) => {
    const added = must(doc, 'add_result_probe', { analysisId: bar.analysisId, name: `p${x}`, point: [x, 1, 0], quantity: 'u_z' });
    doc = added.doc;
    return added.affected[0] ?? '';
  });
  return { bar, probes, doc };
};
const frd = (mesh: Parameters<typeof amFrd>[0]): string =>
  amFrd(mesh, [
    { step: 7, time: 7, szz: 120, uz: 0, uzAt: (x) => (KAPPA_BUILD * x * x) / 2 },
    { step: 8, time: 8, szz: 45, uz: 0, uzAt: (x) => (KAPPA_CUT * x * x) / 2 },
  ]);

interface Report {
  analysisId: string;
  state: string;
  setup: {
    buildDirection: number[];
    layerHeight: number;
    inherentStrain: { source: string; calibrated: boolean } | null;
    releaseSteps: { name: string }[];
  };
  layers: { count: number; emptyLayers: number[] } | null;
  checks: { code: string }[];
  phases: { name: string; step: number; maxDisplacement: { value: number }; probes: { value: number | null }[] }[];
  maxDistortion: { value: number; phase: string } | null;
  curvature: { phase: string; curvature: number | null; residualRms?: number; points: number }[] | null;
  overhang: { id: string; status: string; method?: string; downskinArea?: number; code?: string; onPlate?: { area: number } }[] | null;
  status: string;
  unverified: boolean;
  unverifiedReasons: string[];
  reviewRequired: boolean;
}
const report = (doc: CadDocument, params: Record<string, unknown>, ctx = defaultContext()): { data: Report; summary: string } => {
  const result = execute(doc, 'process_report', params, ctx);
  expect(result.rejected, result.summary).not.toBe(true);
  expect(result.affected).toEqual([]);
  return { data: result.data as Report, summary: result.summary };
};
const refused = (doc: CadDocument, params: Record<string, unknown>, code: string): void => {
  const before = structuredClone(doc);
  const result = execute(doc, 'process_report', params);
  expect(result.rejected, result.summary).toBe(true);
  expect(result.error?.code).toBe(code);
  expect(result.document).toBe(doc);
  expect(doc).toEqual(before);
};

describe('process_report: solved case', () => {
  it('lists the stored phases, the probe readings, the maximum distortion and the beam curvature of every phase', () => {
    const { bar, probes, doc } = probedBar();
    const solved = solveBar(bar, frd, doc);
    const { data, summary } = report(solved.doc, { analysisId: bar.analysisId, curvature: { probeIds: probes, axis: 'x' } }, solved.ctx);
    expect(data.state).toBe('solved');
    expect(data.phases.map((phase) => [phase.name, phase.step])).toEqual([
      ['build', 7],
      ['cut_plate', 8],
    ]);
    expect(data.phases[1]?.probes.map((probe) => probe.value)).toEqual(XS.map((x) => (KAPPA_CUT * x * x) / 2));
    expect(data.maxDistortion?.phase).toBe('cut_plate');
    expect(data.maxDistortion?.value).toBeCloseTo((KAPPA_CUT * 16) / 2, 9);
    expect(data.curvature?.map((row) => row.phase)).toEqual(['build', 'cut_plate']);
    expect(data.curvature?.[0]?.curvature).toBeCloseTo(KAPPA_BUILD, 9);
    expect(data.curvature?.[1]?.curvature).toBeCloseTo(KAPPA_CUT, 9);
    expect(data.curvature?.[1]?.residualRms).toBeLessThan(1e-12);
    expect(data.layers?.count).toBe(3);
    expect(data.layers?.emptyLayers).toEqual([]);
    expect(data.setup.inherentStrain?.source).toBe(STRAIN.source);
    expect(data.setup.releaseSteps.map((step) => step.name)).toEqual(['cut_plate']);
    expect(data.unverified).toBe(false);
    expect(data.reviewRequired).toBe(true);
    expect(summary).toContain('Not approved');
    expect(summary).toContain('max distortion');
  });

  it('is deterministic and pure', () => {
    const { bar, doc } = probedBar();
    const solved = solveBar(bar, frd, doc);
    const before = structuredClone(solved.doc);
    const first = execute(solved.doc, 'process_report', { analysisId: bar.analysisId }, solved.ctx);
    const second = execute(solved.doc, 'process_report', { analysisId: bar.analysisId }, solved.ctx);
    expect(JSON.stringify(first.data)).toBe(JSON.stringify(second.data));
    expect(first.document).toEqual(before);
    expect(solved.doc).toEqual(before);
  });

  it('withholds the numbers when the artifacts are not available (no store)', () => {
    const { bar, doc } = probedBar();
    const solved = solveBar(bar, frd, doc);
    const { data } = report(solved.doc, { analysisId: bar.analysisId });
    expect(data.state).not.toBe('solved');
    expect(data.phases).toEqual([]);
    expect(data.maxDistortion).toBeNull();
    expect(data.curvature).toBeNull();
  });
});

describe('process_report: case without results', () => {
  it('reports the set-up and the findings; an uncalibrated strain makes it unverified', () => {
    const bar = amBar({ release: true });
    const uncalibrated = must(bar.doc, 'set_inherent_strain', { analysisId: bar.analysisId, ...STRAIN, calibrated: false }).doc;
    const { data } = report(uncalibrated, { analysisId: bar.analysisId });
    expect(data.state).toBe('unmeshed');
    expect(data.layers).toBeNull();
    expect(data.phases).toEqual([]);
    expect(data.setup.buildDirection).toEqual([0, 0, 1]);
    expect(data.checks.map((item) => item.code)).toContain('PRC_INHERENT_STRAIN_UNCALIBRATED');
    expect(data.unverified).toBe(true);
    expect(data.unverifiedReasons[0]).toContain('not calibrated');
    expect(data.status).toBe('warn');
  });

  it('a case without an inherent strain: error finding, status fail, unverified', () => {
    const bar = amBar({ strain: false });
    const { data } = report(bar.doc, { analysisId: bar.analysisId });
    expect(data.checks.map((item) => item.code)).toContain('PRC_INHERENT_STRAIN_MISSING');
    expect(data.status).toBe('fail');
    expect(data.unverifiedReasons).toEqual(['no inherent strain set']);
  });

  it('overhang: the built part is checked along the build direction (its bottom is a ceiling); no threshold warns, a rule fails', () => {
    const bar = amBar({ release: true });
    const unset = report(bar.doc, { analysisId: bar.analysisId, overhang: {} }).data;
    expect(unset.overhang?.map((row) => [row.id, row.status])).toEqual([[bar.deposit, 'warn']]);
    expect(unset.overhang?.[0]?.downskinArea).toBe(0);
    const ruled = report(bar.doc, {
      analysisId: bar.analysisId,
      overhang: { threshold: { downskinDeg: 45, source: 'owner rule' }, bandsDeg: [0, 45, 90] },
    }).data;
    expect(ruled.overhang?.[0]?.status).toBe('pass');
    expect(ruled.overhang?.[0]?.onPlate).toMatchObject({ area: 4 });
    expect(ruled.status).toBe('pass');
  });

  it('a part lifted off the plate has a real ceiling: the rule fails and the report fails', () => {
    const bar = amBar({ release: true });
    const lifted = must(bar.doc, 'move_entities', { ids: [bar.deposit], delta: [0, 0, 3] }).doc;
    const data = report(lifted, { analysisId: bar.analysisId, overhang: { threshold: { downskinDeg: 45, source: 'owner rule' } } }).data;
    expect(data.overhang?.[0]?.status).toBe('fail');
    expect(data.status).toBe('fail');
  });
});

describe('process_report: overhang without a plate or a part entity', () => {
  const without = (doc: CadDocument, id: string): CadDocument => ({
    ...doc,
    entities: Object.fromEntries(Object.entries(doc.entities).filter(([key]) => key !== id)),
    order: doc.order.filter((key) => key !== id),
  });

  it('a missing plate entity gives no plate level; a missing built part is a refused row, not a throw', () => {
    const bar = amBar({ release: true });
    const noPlate = report(without(bar.doc, bar.plate), { analysisId: bar.analysisId, overhang: {} }).data;
    expect(noPlate.overhang?.[0]?.status).toBe('warn');
    expect(noPlate.overhang?.[0]?.downskinArea).toBeCloseTo(4, 9);
    const noPart = report(without(bar.doc, bar.deposit), { analysisId: bar.analysisId, overhang: {} }).data;
    expect(noPart.overhang?.[0]).toMatchObject({ status: 'refused', code: 'PRC_OVERHANG_INPUT_INVALID' });
    expect(noPart.status).toBe('fail');
  });

  it('no plate level is passed when the part footprint leaves the plate: the bottom stays a ceiling', () => {
    const bar = amBar({ release: true });
    const wide = must(bar.doc, 'move_entities', { ids: [bar.deposit], delta: [10, 0, 0] }).doc;
    const data = report(wide, { analysisId: bar.analysisId, overhang: { threshold: { downskinDeg: 45, source: 'owner rule' } } }).data;
    expect(data.overhang?.[0]?.status).toBe('fail');
    expect(data.overhang?.[0]?.onPlate).toMatchObject({ area: 0 });
  });

  it('a solved case without probes still lists its phases', () => {
    const bar = amBar({ release: true });
    const solved = solveBar(bar, frd);
    const { data } = report(solved.doc, { analysisId: bar.analysisId }, solved.ctx);
    expect(data.phases.map((phase) => phase.step)).toEqual([7, 8]);
  });
});

describe('process_report: refusals', () => {
  it('unknown case, other case type, no set-up', () => {
    const bar = amBar();
    refused(bar.doc, { analysisId: 'ghost' }, 'FEA_ANALYSIS_NOT_FOUND');
    refused(
      amBar({ type: 'static', setup: false }).doc,
      { analysisId: amBar({ type: 'static', setup: false }).analysisId },
      'PRC_CASE_TYPE',
    );
    const bare = amBar({ setup: false });
    refused(bare.doc, { analysisId: bare.analysisId }, 'PRC_BUILD_SETUP_MISSING');
  });

  it('an invalid overhang rule or bands refuse the whole report up front', () => {
    const bar = amBar();
    refused(
      bar.doc,
      { analysisId: bar.analysisId, overhang: { threshold: { downskinDeg: 45, source: ' ' } } },
      'PRC_REPORT_PARAMS_INVALID',
    );
    refused(
      bar.doc,
      { analysisId: bar.analysisId, overhang: { threshold: { downskinDeg: 95, source: 'x' } } },
      'PRC_REPORT_PARAMS_INVALID',
    );
    refused(bar.doc, { analysisId: bar.analysisId, overhang: { bandsDeg: [0, 60] } }, 'PRC_REPORT_PARAMS_INVALID');
  });

  it('curvature probes must read u_x, u_y or u_z: a u_mag probe is refused', () => {
    const { bar, probes, doc } = probedBar();
    const mag = must(doc, 'add_result_probe', { analysisId: bar.analysisId, name: 'mag', point: [2, 1, 0], quantity: 'u_mag' });
    const { analysisId } = bar;
    const three = [...probes.slice(0, 1), ...probes.slice(1, 2)];
    refused(mag.doc, { analysisId, curvature: { probeIds: [...three, mag.affected[0] ?? ''], axis: 'x' } }, 'PRC_REPORT_PARAMS_INVALID');
    const all = must(doc, 'add_result_probe', { analysisId, name: 'm1', point: [0, 1, 0], quantity: 'u_mag' });
    const second = must(all.doc, 'add_result_probe', { analysisId, name: 'm2', point: [1, 1, 0], quantity: 'u_mag' });
    const third = must(second.doc, 'add_result_probe', { analysisId, name: 'm3', point: [2, 1, 0], quantity: 'u_mag' });
    refused(
      third.doc,
      { analysisId, curvature: { probeIds: [all.affected[0] ?? '', second.affected[0] ?? '', third.affected[0] ?? ''], axis: 'x' } },
      'PRC_REPORT_PARAMS_INVALID',
    );
  });

  it('bad curvature requests: fewer than 3 probes, unknown probe, mixed components, one position', () => {
    const { bar, probes, doc } = probedBar();
    const { analysisId } = bar;
    refused(doc, { analysisId, curvature: { probeIds: probes.slice(0, 2), axis: 'x' } }, 'PRC_REPORT_PARAMS_INVALID');
    refused(doc, { analysisId, curvature: { probeIds: [...probes.slice(0, 2), 'ghost'], axis: 'x' } }, 'PRC_REPORT_PARAMS_INVALID');
    const mixed = must(doc, 'add_result_probe', { analysisId, name: 'ux', point: [2, 1, 0], quantity: 'u_x' });
    refused(
      mixed.doc,
      { analysisId, curvature: { probeIds: [...probes.slice(0, 2), mixed.affected[0] ?? ''], axis: 'x' } },
      'PRC_REPORT_PARAMS_INVALID',
    );
    refused(doc, { analysisId, curvature: { probeIds: probes, axis: 'y' } }, 'PRC_REPORT_PARAMS_INVALID');
  });
});

const trustedSummary = (solved: ReturnType<typeof solveBar>): NonNullable<ReturnType<typeof caseOf>>['results'] & object => {
  const results = caseOf(solved.doc, [...(solved.doc.analysis?.caseOrder ?? [])][0] ?? '')?.results;
  if (results === undefined) throw new Error('no results');
  return results;
};

describe('phaseRows and curvatureRows', () => {
  it('a result value of a heat-style set (no load case name) is ignored; a probe without a value in a phase gives curvature null', () => {
    const { bar, probes, doc } = probedBar();
    const solved = solveBar(bar, frd, doc);
    const analysis = caseOf(solved.doc, bar.analysisId);
    if (analysis === undefined || solved.doc.analysis === undefined) throw new Error('no case');
    const readings = evaluateProbes(analysis, solved.mesh, solved.results, 1).map((reading, index) => ({
      ...reading,
      values: index === 0 ? [{ loadCase: null, step: 1, time: 0, value: 1 }] : reading.values,
    }));
    const summary = trustedSummary(solved);
    const phases = phaseRows(amResultSets(analysis, solved.mesh, solved.results, 1), readings, summary);
    expect(phases.map((phase) => phase.step)).toEqual([7, 8]);
    expect(phases[0]?.probes[0]?.value).toBeNull();
    const rows = curvatureRows(analysis, readings, { probeIds: probes, axis: 'x' }, 1, phases);
    expect(rows.map((row) => row['curvature'])).toEqual([null, null]);
  });
});

describe('fitCurvature', () => {
  it('recovers a parabola exactly, including offset and slope', () => {
    const points = [0, 1, 2, 3, 4.5].map((s) => ({ s, u: 3 - 0.5 * s + 0.01 * s * s }));
    const fit = fitCurvature(points);
    expect(fit?.curvature).toBeCloseTo(0.02, 12);
    expect(fit?.slope).toBeCloseTo(-0.5, 12);
    expect(fit?.offset).toBeCloseTo(3, 12);
    expect(fit?.residualRms).toBeLessThan(1e-12);
  });

  it('returns null for too few or repeated positions and non-finite values', () => {
    expect(
      fitCurvature([
        { s: 0, u: 0 },
        { s: 1, u: 1 },
      ]),
    ).toBeNull();
    expect(
      fitCurvature([
        { s: 1, u: 0 },
        { s: 1, u: 1 },
        { s: 1, u: 2 },
      ]),
    ).toBeNull();
    expect(
      fitCurvature([
        { s: 0, u: 0 },
        { s: 1, u: 1 },
        { s: 2, u: Number.NaN },
      ]),
    ).toBeNull();
    expect(
      fitCurvature([
        { s: 0, u: 0 },
        { s: 1, u: 1 },
        { s: 1, u: 2 },
      ]),
    ).toBeNull();
  });
});
