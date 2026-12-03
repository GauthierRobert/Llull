/** Mesh studies (TOP-U U2): create_topology_study discretization mesh, set_topology_settings / set_topology_regions on a mesh study, persistence. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TOP_MESH_DOF_CAP } from '@cae/topology/defaults';
import { execute } from '@core/commands/registry';
import type { CommandResult } from '@core/commands/types';
import type { FeMeshArtifact } from '@core/model/analysis';
import { analysisInputHash, buildTopologyJob, buildTopologyMeshJob, meshSummary } from '@cae/index';
import { mbbModel, studyOf } from './support';
import { topologyErrors } from '@cae/topology/model';
import { studyRules } from '@cae/topology/rules';
import { contextOf, meshModel, meshStore, meshStudyModel, meshStudyOf } from './meshSupport';

const create = (model: ReturnType<typeof meshModel>, extra: Record<string, unknown> = {}, ctx = contextOf(model.store)): CommandResult =>
  execute(
    model.doc,
    'create_topology_study',
    { analysisId: model.analysisId, name: 'bar', designDomain: [model.entityId], dimension: 3, volumeFraction: 0.5, ...extra },
    ctx,
  );

describe('create_topology_study on a mesh', () => {
  it('creates a mesh study on the current mesh with the default radius of 1.5 median edges', () => {
    const model = meshModel();
    const before = JSON.stringify(model.doc);
    const result = create(model, { discretization: { kind: 'mesh' } });
    expect(result.rejected, result.summary).not.toBe(true);
    expect(JSON.stringify(model.doc)).toBe(before);
    const studyId = result.affected[0] ?? '';
    const study = meshStudyOf(result.document, model.analysisId, studyId);
    expect(study.discretization).toEqual({ kind: 'mesh', meshHash: model.meshHash, depthLayers: 1 });
    expect(study.voxel).toBeUndefined();
    expect(study.dimension).toBe(3);
    expect(study.settings.filter.radius.defaulted).toBe(true);
    expect(study.settings.filter.radius.value).toBeGreaterThan(0);
    expect(result.document.analysis?.cases[model.analysisId]?.topologyOrder).toEqual([studyId]);
    expect(result.summary).toContain('mesh study');
    expect(result.summary).toContain('48 design of 48 C3D4');
  });

  it('takes an explicit mesh hash, the depth layers and C3D10 meshes', () => {
    const model = meshModel({ order: 2 });
    const result = create(model, { discretization: { kind: 'mesh', meshHash: model.meshHash, depthLayers: 2 } });
    expect(result.rejected, result.summary).not.toBe(true);
    const study = meshStudyOf(result.document, model.analysisId, result.affected[0] ?? '');
    expect(study.discretization.depthLayers).toBe(2);
    expect(result.summary).toContain('C3D10');
  });

  it('keeps the voxel form: discretization voxel is stored as the top-level voxel', () => {
    const model = meshModel();
    const result = create(model, { discretization: { kind: 'voxel', voxel: 1 } });
    expect(result.rejected, result.summary).not.toBe(true);
    const study = result.document.analysis?.cases[model.analysisId]?.topology?.[result.affected[0] ?? ''];
    expect(study?.voxel).toBe(1);
    expect(study?.discretization).toBeUndefined();
  });

  it('refuses a mesh study without a mesh, without the artifact, on a stale hash, in 2D and with both forms', () => {
    const unmeshed = meshModel({ meshed: false });
    const missing = create(unmeshed, { discretization: { kind: 'mesh' } });
    expect(missing.error?.code).toBe('TOP_MESH_MISSING');
    expect(missing.document).toBe(unmeshed.doc);
    const model = meshModel();
    const noStore = create(model, { discretization: { kind: 'mesh' } }, contextOf(meshStore()));
    expect(noStore.error?.code).toBe('TOP_MESH_MISSING');
    const stale = create(model, { discretization: { kind: 'mesh', meshHash: 'f'.repeat(64) } });
    expect(stale.error?.code).toBe('TOP_MESH_STALE');
    const flat = create(model, { dimension: 2, discretization: { kind: 'mesh' } });
    expect(flat.error?.code).toBe('TOP_MESH_UNSUPPORTED');
    expect(create(model, { voxel: 1, discretization: { kind: 'mesh' } }).error?.code).toBe('TOP_SETUP_INVALID');
    expect(create(model, { voxel: 1, discretization: { kind: 'voxel', voxel: 1 } }).error?.code).toBe('TOP_SETUP_INVALID');
    expect(create(model, {}).error?.code).toBe('TOP_SETUP_INVALID');
    expect(create(model, { designDomain: ['nope'], discretization: { kind: 'mesh' } }).error?.code).toBe('TOP_DOMAIN_INVALID');
  });

  it('refuses a mesh that is not made of C3D4 / C3D10 tetrahedra or mixes the orders', () => {
    const model = meshModel({ meshed: false });
    const record = (mesh: FeMeshArtifact): ReturnType<typeof execute> => {
      const hash = model.store.put(mesh);
      return execute(
        model.doc,
        'record_fe_mesh',
        { analysisId: model.analysisId, summary: meshSummary(mesh, hash) },
        contextOf(model.store),
      );
    };
    const withBlocks = (blocks: FeMeshArtifact['blocks']): FeMeshArtifact => ({
      ...model.mesh,
      blocks,
      inputHash: analysisInputHash(model.doc, model.analysisId, 'mesh'),
    });
    const shell = record(withBlocks([{ type: 'S3', entityId: model.entityId, elements: [] }]));
    expect(create({ ...model, doc: shell.document }, { discretization: { kind: 'mesh' } }).error?.code).toBe('TOP_MESH_UNSUPPORTED');
    const block = model.mesh.blocks[0];
    const mixed = record(withBlocks([{ ...(block as NonNullable<typeof block>) }, { type: 'C3D10', entityId: 'other', elements: [] }]));
    expect(create({ ...model, doc: mixed.document }, { discretization: { kind: 'mesh' } }).error?.code).toBe('TOP_MESH_UNSUPPORTED');
    const ragged = record(withBlocks([{ type: 'C3D4', entityId: model.entityId, elements: [[1, 1, 2, 3]] }]));
    expect(create({ ...model, doc: ragged.document }, { discretization: { kind: 'mesh' } }).error?.code).toBe('TOP_SETUP_INVALID');
    const unknownNode = record(withBlocks([{ type: 'C3D4', entityId: model.entityId, elements: [[1, 1, 2, 3, 9999]] }]));
    expect(create({ ...model, doc: unknownNode.document }, { discretization: { kind: 'mesh' } }).error?.code).toBe('TOP_SETUP_INVALID');
  });

  it('refuses displacement constraints on a mesh study', () => {
    const model = meshModel();
    const result = create(model, {
      discretization: { kind: 'mesh' },
      objective: {
        kind: 'min_volume',
        maxCompliance: 10,
        displacementConstraints: [{ target: { entityId: model.entityId, pointsNear: [[8, 1, 1]] }, component: 'uz', maxDisplacement: 1 }],
      },
    });
    expect(result.error?.code).toBe('TOP_SETUP_INVALID');
  });
});

describe('settings and regions of a mesh study', () => {
  const model = meshStudyModel();
  const ctx = contextOf(model.store);

  it('stores the solver preconditioner of a mesh or a voxel study and carries it into the job (absent on a voxel job when unset)', () => {
    expect(meshStudyOf(model.doc, model.analysisId, model.studyId).settings.solver).toBeUndefined();
    const set = execute(model.doc, 'set_topology_settings', { studyId: model.studyId, solver: 'jacobi' }, ctx);
    expect(set.rejected, set.summary).not.toBe(true);
    expect(meshStudyOf(set.document, model.analysisId, model.studyId).settings.solver).toBe('jacobi');
    expect(set.summary).toContain('solver jacobi');
    const built = buildTopologyMeshJob(set.document, meshStudyOf(set.document, model.analysisId, model.studyId), model.mesh);
    expect(built.ok && built.job.settings.solver).toBe('jacobi');
    const plain = buildTopologyMeshJob(model.doc, meshStudyOf(model.doc, model.analysisId, model.studyId), model.mesh);
    expect(plain.ok && plain.job.settings.solver).toBe('multigrid');
    expect(plain.ok && plain.job.settingsHash).not.toBe(built.ok && built.job.settingsHash);
    const voxel = mbbModel();
    const voxelSet = execute(voxel.doc, 'set_topology_settings', { studyId: voxel.studyId, solver: 'jacobi' });
    expect(voxelSet.error, voxelSet.summary).toBeUndefined();
    const voxelJob = buildTopologyJob(voxelSet.document, studyOf(voxelSet.document, voxel.analysisId, voxel.studyId));
    expect(voxelJob.ok && voxelJob.job.settings.solver).toBe('jacobi');
    const voxelPlain = buildTopologyJob(voxel.doc, studyOf(voxel.doc, voxel.analysisId, voxel.studyId));
    expect(voxelPlain.ok && 'solver' in voxelPlain.job.settings).toBe(false);
    expect(voxelPlain.ok && voxelPlain.job.settingsHash).not.toBe(voxelJob.ok && voxelJob.job.settingsHash);
  });

  it('stores the AMG storage precision of a mesh study, carries it into the job and refuses it on a voxel study', () => {
    expect(meshStudyOf(model.doc, model.analysisId, model.studyId).settings.amgPrecision).toBeUndefined();
    const set = execute(model.doc, 'set_topology_settings', { studyId: model.studyId, amgPrecision: 'mixed' }, ctx);
    expect(set.rejected, set.summary).not.toBe(true);
    expect(meshStudyOf(set.document, model.analysisId, model.studyId).settings.amgPrecision).toBe('mixed');
    expect(set.summary).toContain('amgPrecision mixed');
    const built = buildTopologyMeshJob(set.document, meshStudyOf(set.document, model.analysisId, model.studyId), model.mesh);
    expect(built.ok && built.job.settings.amgPrecision).toBe('mixed');
    const plain = buildTopologyMeshJob(model.doc, meshStudyOf(model.doc, model.analysisId, model.studyId), model.mesh);
    expect(plain.ok && 'amgPrecision' in plain.job.settings).toBe(false);
    expect(plain.ok && plain.job.settingsHash).not.toBe(built.ok && built.job.settingsHash);
    const explicit = execute(model.doc, 'set_topology_settings', { studyId: model.studyId, amgPrecision: 'f64' }, ctx);
    const explicitJob = buildTopologyMeshJob(
      explicit.document,
      meshStudyOf(explicit.document, model.analysisId, model.studyId),
      model.mesh,
    );
    expect(explicitJob.ok && explicitJob.job.settingsHash).toBe(plain.ok && plain.job.settingsHash);
    const same = execute(set.document, 'set_topology_settings', { studyId: model.studyId, amgPrecision: 'mixed' }, ctx);
    expect(same.error?.code).toBe('TOP_SETUP_INVALID');
    const voxel = mbbModel();
    const refused = execute(voxel.doc, 'set_topology_settings', { studyId: voxel.studyId, amgPrecision: 'mixed' });
    expect(refused.error?.code).toBe('TOP_SETUP_INVALID');
    expect(refused.summary).toContain('mesh-study');
    const invalid = execute(model.doc, 'set_topology_settings', { studyId: model.studyId, amgPrecision: 'f16' }, ctx);
    expect(invalid.summary).toContain('invalid params');
  });

  it('accepts symmetry and extrusion (enforced natively) and a minimum member size', () => {
    for (const manufacturing of [{ symmetry: ['XY'] }, { symmetry: [], extrusion: { axis: 'z' } }]) {
      const set = execute(model.doc, 'set_topology_settings', { studyId: model.studyId, manufacturing }, ctx);
      expect(set.rejected, set.summary).not.toBe(true);
      const study = meshStudyOf(set.document, model.analysisId, model.studyId);
      expect(study.manufacturing.symmetry).toEqual(manufacturing.symmetry);
      expect(study.manufacturing.extrusion?.axis).toBe(manufacturing.extrusion?.axis);
      expect(studyRules(set.document, study).join(' ')).toContain(
        manufacturing.extrusion === undefined ? 'mirrored-element pairing' : 'median element size',
      );
    }
    const ok = execute(
      model.doc,
      'set_topology_settings',
      { studyId: model.studyId, manufacturing: { symmetry: [], minMemberSize: 2 } },
      ctx,
    );
    expect(ok.rejected, ok.summary).not.toBe(true);
    expect(meshStudyOf(ok.document, model.analysisId, model.studyId).manufacturing.minMemberSize).toBe(2);
    expect(ok.summary).not.toContain('voxel');
    const bad = execute(
      model.doc,
      'set_topology_settings',
      { studyId: model.studyId, manufacturing: { symmetry: [], minMemberSize: -1 } },
      ctx,
    );
    expect(bad.error?.code).toBe('TOP_SETUP_INVALID');
  });

  it('sets box and entity regions on element centroids and refuses what the voxel path refuses', () => {
    const tip = { kind: 'box', min: [6, -1, -1], max: [9, 3, 3] };
    const before = JSON.stringify(model.doc);
    const set = execute(model.doc, 'set_topology_regions', { studyId: model.studyId, keepIn: [tip] }, ctx);
    expect(JSON.stringify(model.doc)).toBe(before);
    expect(set.rejected, set.summary).not.toBe(true);
    expect(set.summary).toMatch(/1 keep-in region\(s\) = \d+ elements/);
    expect(meshStudyOf(set.document, model.analysisId, model.studyId).keepIn).toEqual([tip]);
    const away = execute(
      model.doc,
      'set_topology_regions',
      { studyId: model.studyId, keepIn: [{ kind: 'box', min: [20, 0, 0], max: [30, 1, 1] }] },
      ctx,
    );
    expect(away.error?.code).toBe('TOP_REGION_OUTSIDE_DOMAIN');
    const whole = execute(
      model.doc,
      'set_topology_regions',
      { studyId: model.studyId, keepIn: [{ kind: 'box', min: [-1, -1, -1], max: [9, 3, 3] }] },
      ctx,
    );
    expect(whole.error?.code).toBe('TOP_KEEPIN_EXCEEDS_BUDGET');
    const both = execute(model.doc, 'set_topology_regions', { studyId: model.studyId, keepIn: [tip], keepOut: [tip] }, ctx);
    expect(both.error?.code).toBe('TOP_SETUP_INVALID');
    const target = execute(
      model.doc,
      'set_topology_regions',
      { studyId: model.studyId, keepIn: [{ kind: 'target', target: { entityId: model.entityId, facesNear: [[8, 1, 1]] } }] },
      ctx,
    );
    expect(target.rejected, target.summary).not.toBe(true);
    expect(target.summary).toContain('keep-in region(s) =');
    const edge = execute(
      model.doc,
      'set_topology_regions',
      { studyId: model.studyId, keepIn: [{ kind: 'target', target: { entityId: model.entityId, edgesNear: [[8, 0, 0]] } }] },
      ctx,
    );
    expect(edge.error?.code).toBe('TOP_REGION_OUTSIDE_DOMAIN');
    expect(edge.summary).toContain('edgesNear');
    const noMesh = execute(model.doc, 'set_topology_regions', { studyId: model.studyId, keepIn: [tip] }, contextOf(meshStore()));
    expect(noMesh.error?.code).toBe('TOP_MESH_MISSING');
  });

  it('takes an entity region: the elements whose centroid is inside another solid', () => {
    const boss = execute(model.doc, 'add_box', { size: [3, 2, 2], position: [5, 0, 0], anchor: 'min' });
    const bossId = boss.affected[0] ?? '';
    const set = execute(
      boss.document,
      'set_topology_regions',
      { studyId: model.studyId, keepOut: [{ kind: 'entity', entityId: bossId }] },
      ctx,
    );
    expect(set.rejected, set.summary).not.toBe(true);
    expect(set.summary).toMatch(/1 keep-out region\(s\) = [1-9]\d* elements/);
    const notSolid = execute(
      model.doc,
      'set_topology_regions',
      { studyId: model.studyId, keepOut: [{ kind: 'entity', entityId: 'nope' }] },
      ctx,
    );
    expect(notSolid.error?.code).toBe('TOP_REGION_OUTSIDE_DOMAIN');
  });
});

describe('persistence of the discretization', () => {
  const rawOf = (doc: unknown): Record<string, unknown> => JSON.parse(JSON.stringify(doc)) as Record<string, unknown>;
  const mutated = (edit: (study: Record<string, unknown>) => void): string[] => {
    const model = meshStudyModel();
    const raw = rawOf(model.doc);
    const cases = (raw['analysis'] as { cases: Record<string, { topology: Record<string, Record<string, unknown>> }> }).cases;
    const study = cases[model.analysisId]?.topology[model.studyId] as Record<string, unknown>;
    edit(study);
    return topologyErrors(raw);
  };

  it('accepts a mesh study and a voxel study written before TOP-U', () => {
    expect(mutated(() => undefined)).toEqual([]);
    const voxelModel = meshModel();
    const voxel = create(voxelModel, { voxel: 1 });
    expect(topologyErrors(rawOf(voxel.document))).toEqual([]);
  });

  it('validates settings.solver on load: multigrid / jacobi, on mesh and voxel studies', () => {
    const setSolver =
      (value: unknown) =>
      (s: Record<string, unknown>): void =>
        void ((s['settings'] as Record<string, unknown>)['solver'] = value);
    expect(mutated(setSolver('jacobi'))).toEqual([]);
    expect(mutated(setSolver('multigrid'))).toEqual([]);
    expect(mutated(setSolver('cg'))[0]).toContain('settings.solver must be multigrid or jacobi');
    expect(mutated(setSolver(3))[0]).toContain('settings.solver must be');
    const voxel = create(meshModel(), { voxel: 1 });
    const raw = rawOf(voxel.document);
    const cases = (raw['analysis'] as { cases: Record<string, { topology: Record<string, Record<string, unknown>> }> }).cases;
    const only = Object.values(Object.values(cases)[0]?.topology ?? {})[0] as Record<string, unknown>;
    (only['settings'] as Record<string, unknown>)['solver'] = 'jacobi';
    expect(topologyErrors(raw)).toEqual([]);
    (only['settings'] as Record<string, unknown>)['solver'] = 'cg';
    expect(topologyErrors(raw)[0]).toContain('settings.solver must be multigrid or jacobi');
  });

  it('validates settings.amgPrecision on load: f64 / mixed, mesh studies only', () => {
    const setPrecision =
      (value: unknown) =>
      (s: Record<string, unknown>): void =>
        void ((s['settings'] as Record<string, unknown>)['amgPrecision'] = value);
    expect(mutated(setPrecision('mixed'))).toEqual([]);
    expect(mutated(setPrecision('f64'))).toEqual([]);
    expect(mutated(setPrecision('f16'))[0]).toContain('settings.amgPrecision must be f64 or mixed');
    const voxel = create(meshModel(), { voxel: 1 });
    const raw = rawOf(voxel.document);
    const cases = (raw['analysis'] as { cases: Record<string, { topology: Record<string, Record<string, unknown>> }> }).cases;
    const only = Object.values(Object.values(cases)[0]?.topology ?? {})[0] as Record<string, unknown>;
    (only['settings'] as Record<string, unknown>)['amgPrecision'] = 'mixed';
    expect(topologyErrors(raw)[0]).toContain('mesh-study setting');
  });

  it('enforces exactly one discretization form and a consistent mesh study', () => {
    expect(mutated((s) => void (s['voxel'] = 1))[0]).toContain('either voxel or discretization');
    expect(mutated((s) => void delete s['discretization'])[0]).toContain('voxel must be > 0');
    expect(mutated((s) => void (s['discretization'] = { kind: 'mesh', meshHash: '', depthLayers: 1 }))[0]).toContain(
      'discretization must be',
    );
    expect(mutated((s) => void (s['discretization'] = { kind: 'mesh', meshHash: 'a', depthLayers: 0 }))[0]).toContain('depthLayers');
    expect(mutated((s) => void (s['discretization'] = 'mesh'))[0]).toContain('malformed');
    expect(mutated((s) => void (s['dimension'] = 2))[0]).toContain('mesh study is 3D');
    expect(mutated((s) => void (s['manufacturing'] = { symmetry: ['XY'] }))).toEqual([]);
    expect(mutated((s) => void (s['discretization'] = { kind: 'voxel', voxel: -1 }))[0]).toContain('discretization.voxel');
    expect(mutated((s) => void (s['discretization'] = { kind: 'voxel', voxel: 2 }))).toEqual([]);
    expect(mutated((s) => void (s['result'] = { fieldHash: 'a', grid: { nx: 1 } }))[0]).toContain('result.grid');
  });
});

describe('native cap parity', () => {
  it('TOP_MESH_DOF_CAP equals the native constant', () => {
    const source = readFileSync(path.resolve(__dirname, '../../../../solver/crates/llull-topopt/src/unstructured/mod.rs'), 'utf8');
    const match = /pub const TOP_MESH_DOF_CAP: usize = ([\d_]+);/.exec(source);
    expect(match).not.toBeNull();
    expect(Number((match?.[1] ?? '').replace(/_/g, ''))).toBe(TOP_MESH_DOF_CAP);
  });
});
