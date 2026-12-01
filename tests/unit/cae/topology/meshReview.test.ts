/** TOP-U U2 review round 1: region validation on load, moments, units of the document, degenerate fields, artifact shapes, comparison refusals. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { FeMeshArtifact } from '@core/model/analysis';
import type { FeTopologyMeshArtifact } from '@core/model/topology';
import type { CadDocument, MeshSolidEntity } from '@core/model/types';
import {
  analysisInputHash,
  meshSummary,
  buildTopologyMeshArtifact,
  buildTopologyMeshJob,
  topologyMeshSummary,
  type TopologyMeshJob,
} from '@cae/index';
import { fieldBytes } from '@cae/topology/artifact';
import { isMeshRefusal, meshDomainOf, type MeshDomain } from '@cae/topology/meshDomain';
import { marchingMeshIso } from '@cae/topology/meshIso';
import { compareToOptimum } from '@cae/topology/rebuildCompare';
import { topologyErrors } from '@cae/topology/model';
import { contextOf, meshModel, meshStudyModel, meshStudyOf } from './meshSupport';

type Model = ReturnType<typeof meshStudyModel>;
const jobOf = (model: Model): TopologyMeshJob => {
  const built = buildTopologyMeshJob(model.doc, meshStudyOf(model.doc, model.analysisId, model.studyId), model.mesh);
  if (!built.ok) throw new Error(`${built.code}: ${built.message}`);
  return built.job;
};
const output = {
  compliance: 1,
  perLoadCase: { LC1: 1 },
  iterations: 2,
  status: 'converged' as const,
  history: [{ it: 1, compliance: 1, volume: 0.5, change: 0.1 }],
  device: 'cpu' as const,
  deterministic: true,
  version: 't',
};
const solveWith = (model: Model, pick: (x: number) => number): { hash: string; artifact: FeTopologyMeshArtifact; doc: CadDocument } => {
  const job = jobOf(model);
  const per = 4;
  const values = Array.from({ length: job.grid.elements }, (_, e) => {
    let x = 0;
    for (let k = 0; k < 4; k += 1) x += (job.nodes[3 * (job.elements[per * e + k] ?? 0)] ?? 0) / 4;
    return pick(x);
  });
  const artifact = buildTopologyMeshArtifact(job, fieldBytes(values), output, 'topopt');
  if (typeof artifact === 'string') throw new Error(artifact);
  const hash = model.store.put(artifact);
  const result = execute(model.doc, 'record_topology_result', { studyId: model.studyId, fieldHash: hash }, contextOf(model.store));
  if (result.rejected === true) throw new Error(result.summary);
  return { hash, artifact, doc: result.document };
};

describe('regions of a file are validated on load', () => {
  const raw = (edit: (study: Record<string, unknown>) => void): string[] => {
    const model = meshStudyModel();
    const doc = JSON.parse(JSON.stringify(model.doc)) as {
      analysis: { cases: Record<string, { topology: Record<string, Record<string, unknown>> }> };
    };
    edit(doc.analysis.cases[model.analysisId]?.topology[model.studyId] as Record<string, unknown>);
    return topologyErrors(doc as unknown as Record<string, unknown>);
  };
  it('refuses a malformed region of either list and manufacturing block', () => {
    expect(raw((s) => void (s['keepIn'] = [0]))[0]).toContain('keepIn[0] is malformed');
    expect(raw((s) => void (s['keepOut'] = [{ kind: 'box', min: [0, 0, 0], max: [1, 1, 1] }, { kind: 'entity' }]))[0]).toContain(
      'keepOut[1] is malformed',
    );
    expect(raw((s) => void (s['keepIn'] = [{ kind: 'target' }]))[0]).toContain('keepIn[0] is malformed');
    expect(raw((s) => void (s['keepIn'] = [{ kind: 'box', min: [0] }]))[0]).toContain('keepIn[0] is malformed');
    const target = { entityId: 'e', pointsNear: [[0, 0, 0]] };
    expect(raw((s) => void (s['keepIn'] = [{ kind: 'target', target, depthVoxels: 0 }]))[0]).toContain('malformed');
    expect(
      raw(
        (s) =>
          void (s['keepIn'] = [
            { kind: 'target', target, depthVoxels: 2 },
            { kind: 'entity', entityId: 'e' },
          ]),
      ),
    ).toEqual([]);
    expect(raw((s) => void (s['manufacturing'] = { symmetry: 'XY' }))[0]).toContain('manufacturing.symmetry');
    expect(raw((s) => void (s['manufacturing'] = { symmetry: [], extrusion: { axis: 'q' } }))[0]).toContain('extrusion.axis');
    expect(raw((s) => void (s['manufacturing'] = { symmetry: [], minMemberSize: -1 }))[0]).toContain('minMemberSize');
  });
});

describe('moment loads', () => {
  it('become a statically equivalent force couple', () => {
    const model = meshStudyModel({ load: 'moment' });
    const job = jobOf(model);
    const sum = [0, 0, 0];
    const moment = [0, 0, 0];
    job.loadCases[0]?.dofs.forEach((dof, i) => {
      const node = Math.floor(dof / 3);
      const f = [0, 0, 0];
      f[dof % 3] = job.loadCases[0]?.values[i] ?? 0;
      const r = [0, 1, 2].map((k) => job.nodes[3 * node + k] ?? 0);
      for (let k = 0; k < 3; k += 1) sum[k] = (sum[k] ?? 0) + (f[k] ?? 0);
      moment[0] = (moment[0] ?? 0) + ((r[1] ?? 0) * (f[2] ?? 0) - (r[2] ?? 0) * (f[1] ?? 0));
      moment[1] = (moment[1] ?? 0) + ((r[2] ?? 0) * (f[0] ?? 0) - (r[0] ?? 0) * (f[2] ?? 0));
      moment[2] = (moment[2] ?? 0) + ((r[0] ?? 0) * (f[1] ?? 0) - (r[1] ?? 0) * (f[0] ?? 0));
    });
    sum.forEach((v) => expect(Math.abs(v)).toBeLessThan(1e-9));
    expect(moment[0]).toBeCloseTo(0, 9);
    expect(moment[1]).toBeCloseTo(10, 9);
    expect(moment[2]).toBeCloseTo(0, 9);
  });
});

describe('creation refusals', () => {
  it('names a missing or unverified mesh before comparing an explicit hash', () => {
    const unmeshed = meshModel({ meshed: false });
    const result = execute(
      unmeshed.doc,
      'create_topology_study',
      {
        analysisId: unmeshed.analysisId,
        name: 'x',
        designDomain: [unmeshed.entityId],
        dimension: 3,
        volumeFraction: 0.5,
        discretization: { kind: 'mesh', meshHash: unmeshed.meshHash },
      },
      contextOf(unmeshed.store),
    );
    expect(result.error?.code).toBe('TOP_MESH_MISSING');
  });
});

describe('the document unit', () => {
  it.each([
    ['cm', 10],
    ['in', 1],
    ['m', 1],
  ] as const)('keeps document units in %s: radius, regions, volume and iso positions', (units, mmPerUnit) => {
    const model = meshStudyModel({ units });
    const study = meshStudyOf(model.doc, model.analysisId, model.studyId);
    const job = jobOf(model);
    expect(job.settings.filter.radius).toBeCloseTo(study.settings.filter.radius.value * mmPerUnit, 9);
    // the bar is 8 mm long: a keep-in box over its last 2 mm, given in document units
    const box = { kind: 'box', min: [6 / mmPerUnit, -1, -1], max: [9 / mmPerUnit, 3, 3] };
    const set = execute(model.doc, 'set_topology_regions', { studyId: model.studyId, keepIn: [box] }, contextOf(model.store));
    expect(set.rejected, set.summary).not.toBe(true);
    const solved = solveWith(model, (x) => (x < 4 ? 1 : 0));
    const result = meshStudyOf(solved.doc, model.analysisId, model.studyId).result;
    const bar = 8 * 2 * 2;
    expect(result?.thresholdedVolume).toBeGreaterThan((0.3 * bar) / mmPerUnit ** 3);
    expect(result?.thresholdedVolume).toBeLessThan((0.7 * bar) / mmPerUnit ** 3);
    const derived = solved.doc.entities[meshStudyOf(solved.doc, model.analysisId, model.studyId).derivedEntityId ?? ''] as MeshSolidEntity;
    const xs = derived.mesh.positions.filter((_, i) => i % 3 === 0);
    expect(Math.max(...xs)).toBeLessThanOrEqual(8 / mmPerUnit + 1e-12);
    expect(Math.max(...xs)).toBeGreaterThan(2 / mmPerUnit);
  });

  it('refuses a mesh in another unit system than the analysis', () => {
    const model = meshStudyModel();
    const metric = { ...model.mesh, unitSystem: 'N-m-kg-s' } as FeMeshArtifact;
    const built = buildTopologyMeshJob(model.doc, meshStudyOf(model.doc, model.analysisId, model.studyId), metric);
    expect(!built.ok && built.message).toContain('re-mesh');
    const solved = solveWith(model, () => 1);
    const summary = topologyMeshSummary(
      model.doc,
      meshStudyOf(model.doc, model.analysisId, model.studyId),
      solved.artifact,
      solved.hash,
      metric,
    );
    expect(summary).toContain('re-mesh');
  });
});

describe('summary refusals and comparison fallbacks', () => {
  const model = meshStudyModel();
  const study = meshStudyOf(model.doc, model.analysisId, model.studyId);
  const solved = solveWith(model, () => 1);
  it('refuses another mesh, a missing mesh, a short field and a wrong element count', () => {
    const other = { ...model.mesh, mesherVersion: '2' };
    const otherHash = model.store.put(other);
    const wrong = { ...solved.artifact, meshHash: otherHash };
    expect(topologyMeshSummary(model.doc, study, wrong, 'h', other)).toContain('built on mesh');
    expect(topologyMeshSummary(model.doc, study, solved.artifact, 'h', null)).toContain('not in the artifact store');
    expect(topologyMeshSummary(model.doc, study, { ...solved.artifact, xPhys: 'AAAA' }, 'h', model.mesh)).toContain('does not decode');
    const empty = { ...model.mesh, blocks: [] };
    expect(topologyMeshSummary(model.doc, study, solved.artifact, 'h', empty)).toContain('no element block');
    expect(topologyMeshSummary(model.doc, { ...study, analysisId: 'nope' }, solved.artifact, 'h', model.mesh)).toContain(
      "no analysis 'nope'",
    );
    const record = execute(
      model.doc,
      'record_topology_result',
      { studyId: model.studyId, fieldHash: model.store.put(wrong) },
      contextOf(model.store),
    );
    expect(record.error?.code).toBe('TOP_SUMMARY_MISMATCH');
    expect(record.summary).toContain('built on mesh');
  });
  it('compareToOptimum names what is missing', () => {
    const trusted = {
      state: 'solved' as const,
      summary: null,
      artifact: solved.artifact,
      field: new Float32Array(48),
      mesh: null,
      problem: null,
    };
    expect(compareToOptimum(model.doc, study, trusted, 'x')).toContain('mesh of the result');
    const voxelLike = { ...study } as never;
    delete (voxelLike as { discretization?: unknown }).discretization;
    expect(compareToOptimum(model.doc, voxelLike, trusted, 'x')).toContain('not a voxel field');
    expect(compareToOptimum(model.doc, study, { ...trusted, mesh: { ...model.mesh, blocks: [] } }, 'x')).toContain('no element block');
  });
});

describe('degenerate fields of the iso-surface', () => {
  const domainOf = (mesh: FeMeshArtifact): MeshDomain => {
    const domain = meshDomainOf(mesh, [mesh.blocks[0]?.entityId ?? '']);
    if (isMeshRefusal(domain)) throw new Error(domain.message);
    return domain;
  };
  const closed = (surface: { indices: readonly number[]; positions: readonly number[] }): boolean => {
    const edges = new Map<string, number>();
    for (let t = 0; t < surface.indices.length; t += 3)
      for (let k = 0; k < 3; k += 1) {
        const [a, b] = [surface.indices[t + k] ?? 0, surface.indices[t + ((k + 1) % 3)] ?? 0];
        const key = a < b ? `${a}-${b}` : `${b}-${a}`;
        edges.set(key, (edges.get(key) ?? 0) + 1);
      }
    return [...edges.values()].every((n) => n === 2);
  };
  const model = meshStudyModel();
  const domain = domainOf(model.mesh);
  it('gives no surface for a field exactly at the threshold', () => {
    const surface = marchingMeshIso(domain, new Float32Array(domain.count).fill(0.5), 0.5, 1);
    expect(surface.indices).toEqual([]);
  });
  it('stays closed and finite with a node exactly at the threshold', () => {
    const field = new Float32Array(domain.count).map((_, e) => ((domain.centroids[3 * e] ?? 0) < 4 ? 1 : 0.5));
    const surface = marchingMeshIso(domain, field, 0.5, 1);
    expect(surface.positions.every(Number.isFinite)).toBe(true);
    expect(closed(surface)).toBe(true);
  });
  it('skips a zero-volume element instead of producing NaN vertices', () => {
    const block = model.mesh.blocks[0];
    if (block === undefined) throw new Error('no block');
    const flat: FeMeshArtifact = { ...model.mesh, blocks: [{ ...block, elements: [...block.elements, [9999, 1, 2, 3, 3]] }] };
    const flatDomain = domainOf(flat);
    const field = new Float32Array(flatDomain.count).map((_, e) => ((flatDomain.centroids[3 * e] ?? 0) < 4 ? 1 : 0));
    const surface = marchingMeshIso(flatDomain, field, 0.5, 1);
    expect(surface.positions.every(Number.isFinite)).toBe(true);
  });
});

describe('job refusals of a damaged mesh', () => {
  /** `base` with `edit(mesh)` recorded as its mesh and a new study on it. */
  const withMesh = (base: Model, edit: (mesh: FeMeshArtifact) => FeMeshArtifact): Model => {
    const mesh = edit({ ...base.mesh, inputHash: analysisInputHash(base.doc, base.analysisId, 'mesh') });
    const hash = base.store.put(mesh);
    const recorded = execute(
      base.doc,
      'record_fe_mesh',
      { analysisId: base.analysisId, summary: meshSummary(mesh, hash) },
      contextOf(base.store),
    );
    const created = execute(
      recorded.document,
      'create_topology_study',
      {
        analysisId: base.analysisId,
        name: 'again',
        designDomain: [base.entityId],
        dimension: 3,
        volumeFraction: 0.5,
        discretization: { kind: 'mesh' },
      },
      contextOf(base.store),
    );
    return { ...base, doc: created.document, mesh, meshHash: hash, studyId: created.affected[0] ?? '' };
  };
  const codeOf = (model: Model): string => {
    const built = buildTopologyMeshJob(model.doc, meshStudyOf(model.doc, model.analysisId, model.studyId), model.mesh);
    return built.ok ? 'ok' : built.code;
  };
  it('refuses a pressure on an unknown element and a force on an unknown node', () => {
    const pressure = meshStudyModel({ load: 'pressure' });
    const key = `L_${pressure.loadId}`;
    expect(codeOf(withMesh(pressure, (m) => ({ ...m, faceSets: { [key]: [[99999, 1]] } })))).toBe('TOP_SETUP_INVALID');
    const force = meshStudyModel();
    expect(codeOf(withMesh(force, (m) => ({ ...m, nodeSets: { ...m.nodeSets, [`L_${force.loadId}`]: [99999] } })))).toBe(
      'TOP_SETUP_INVALID',
    );
  });
  it('names an unresolved load target and reads the supports of other constraint kinds', () => {
    const base = meshStudyModel();
    expect(codeOf(withMesh(base, (m) => ({ ...m, nodeSets: { ...m.nodeSets, [`L_${base.loadId}`]: [] } })))).toBe('FEA_TARGET_UNRESOLVED');
    const constrained = (patch: Record<string, unknown>): Model => {
      const doc = JSON.parse(JSON.stringify(base.doc)) as CadDocument;
      const analysisCase = doc.analysis?.cases[base.analysisId];
      const constraint = analysisCase?.constraints[base.supportId] as unknown as Record<string, unknown>;
      Object.assign(constraint, patch);
      return { ...base, doc };
    };
    const jobCode = (model: Model): { ok: boolean; code: string; fixed: number } => {
      const built = buildTopologyMeshJob(model.doc, meshStudyOf(model.doc, model.analysisId, model.studyId), model.mesh);
      return { ok: built.ok, code: built.ok ? 'ok' : built.code, fixed: built.ok ? built.job.fixedDofs.length : 0 };
    };
    expect(jobCode(constrained({ kind: 'displacement', dofs: { rx: 0 } })).code).toBe('TOP_SETUP_INVALID');
    expect(jobCode(constrained({ kind: 'displacement', dofs: { ux: 0, uy: 0 } })).fixed).toBe(8);
    expect(jobCode(constrained({ kind: 'symmetry' }))).toMatchObject({ ok: true, fixed: 4 });
    const missing = JSON.parse(JSON.stringify(base.doc)) as CadDocument;
    const orderOf = missing.analysis?.cases[base.analysisId];
    if (orderOf !== undefined) (orderOf as unknown as { constraintOrder: string[] }).constraintOrder = ['ghost', base.supportId];
    expect(jobCode({ ...base, doc: missing }).ok).toBe(true);
  });
});

describe('unverified material', () => {
  it('is reported by check_topology and carried by the job', () => {
    const model = meshStudyModel({ basis: 'typical' });
    expect(jobOf(model).material.unverifiedReasons.length).toBeGreaterThan(0);
    const checked = execute(model.doc, 'check_topology', { studyId: model.studyId }, contextOf(model.store)).data as {
      items: { code: string }[];
    };
    expect(checked.items.map((item) => item.code)).toContain('TOP_INPUT_UNVERIFIED');
  });
});

describe('load case weights', () => {
  it('reach the job', () => {
    const model = meshStudyModel();
    const weighted = execute(
      model.doc,
      'set_topology_objective',
      { studyId: model.studyId, objective: { kind: 'min_compliance', loadCaseWeights: { LC1: 2 } } },
      contextOf(model.store),
    );
    expect(weighted.rejected, weighted.summary).not.toBe(true);
    expect(jobOf({ ...model, doc: weighted.document }).loadCases[0]?.weight).toBe(2);
  });
});
