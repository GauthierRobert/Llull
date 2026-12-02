/** buildTopologyMeshJob (TOP-U U2): the nodal forces, fixed dofs, design mask and refusals of a mesh study. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { FeMeshArtifact } from '@core/model/analysis';
import { analysisInputHash, buildTopologyMeshJob, meshSummary, type TopologyMeshJob } from '@cae/index';
import { topologyInputHash } from '@cae/topology/hash';
import { constrainedComponents, pressureForces } from '@cae/topology/meshLoads';
import { meshDomainOf, isMeshRefusal, medianEdge } from '@cae/topology/meshDomain';
import { withInertialLoad } from '../inertialInject';
import { contextOf, meshStudyModel, meshStudyOf } from './meshSupport';

type Model = ReturnType<typeof meshStudyModel>;

const jobOf = (model: Model, mesh: FeMeshArtifact | null = model.mesh): TopologyMeshJob => {
  const built = buildTopologyMeshJob(model.doc, meshStudyOf(model.doc, model.analysisId, model.studyId), mesh);
  if (!built.ok) throw new Error(`${built.code}: ${built.message}`);
  return built.job;
};

const refusal = (model: Model, mesh: FeMeshArtifact | null = model.mesh): string => {
  const built = buildTopologyMeshJob(model.doc, meshStudyOf(model.doc, model.analysisId, model.studyId), mesh);
  return built.ok ? 'ok' : built.code;
};

/** The sum of the nodal forces of the first load case along component `c`. */
const total = (job: TopologyMeshJob, component: number): number =>
  job.loadCases[0]?.dofs.reduce((sum, dof, i) => sum + (dof % 3 === component ? (job.loadCases[0]?.values[i] ?? 0) : 0), 0) ?? 0;

/** `model` with `mesh` recorded as the analysis mesh (the study keeps naming the old one unless re-created). */
function remeshed(model: Model, mesh: FeMeshArtifact): Model {
  const fixed = { ...mesh, inputHash: analysisInputHash(model.doc, model.analysisId, 'mesh') };
  const hash = model.store.put(fixed);
  const recorded = execute(
    model.doc,
    'record_fe_mesh',
    { analysisId: model.analysisId, summary: meshSummary(fixed, hash) },
    contextOf(model.store),
  );
  return { ...model, doc: recorded.document, mesh: fixed, meshHash: hash };
}

describe('buildTopologyMeshJob', () => {
  it('builds the nodes, elements, mask, supports and the force of a C3D4 cantilever', () => {
    const model = meshStudyModel();
    const before = JSON.stringify(model.doc);
    const job = jobOf(model);
    expect(JSON.stringify(model.doc)).toBe(before);
    expect(job.elementType).toBe('C3D4');
    expect(job.nodes.length / 3).toBe(model.mesh.nodes.length);
    expect(job.elements.length).toBe(4 * 48);
    expect(job.grid).toMatchObject({ kind: 'mesh', meshHash: model.meshHash, elements: 48, active: 48, elementType: 'C3D4', dofs: 3 * 36 });
    // clamp at x = 0: 4 nodes x 3 components
    expect(job.fixedDofs).toHaveLength(12);
    expect(job.fixedDofs.every((dof) => (job.nodes[3 * Math.floor(dof / 3)] ?? 1) === 0)).toBe(true);
    expect(total(job, 2)).toBeCloseTo(-1, 12);
    expect(total(job, 0)).toBeCloseTo(0, 12);
    expect(job.loadCases[0]).toMatchObject({ name: 'LC1', weight: 1 });
    expect(job.material.youngsModulus).toBeCloseTo(1000, 9);
    expect(job.material.poisson).toBeCloseTo(0.3, 12);
    // protectLoadSupport keeps the elements at the clamp and the tip solid
    expect(job.grid.keepIn).toBeGreaterThan(0);
    expect(job.designMask.every((flag) => flag === 1 || flag === 2)).toBe(true);
    expect(job.inputHash).toBe(topologyInputHash(model.doc, meshStudyOf(model.doc, model.analysisId, model.studyId)));
    expect(job.settings.filter.radius).toBeCloseTo(
      meshStudyOf(model.doc, model.analysisId, model.studyId).settings.filter.radius.value,
      12,
    );
    expect(job.warnings).toEqual([]);
  });

  it('keeps every element free without protectLoadSupport and marks keep-out regions 3', () => {
    const model = meshStudyModel();
    const free = execute(model.doc, 'set_topology_settings', { studyId: model.studyId, protectLoadSupport: false }, contextOf(model.store));
    const withOut = execute(
      free.document,
      'set_topology_regions',
      { studyId: model.studyId, keepOut: [{ kind: 'box', min: [3, -1, -1], max: [5, 3, 3] }] },
      contextOf(model.store),
    );
    expect(withOut.rejected, withOut.summary).not.toBe(true);
    const job = jobOf({ ...model, doc: withOut.document });
    expect(job.grid.keepIn).toBe(0);
    expect(job.grid.keepOut).toBeGreaterThan(0);
    expect(job.designMask.filter((flag) => flag === 3)).toHaveLength(job.grid.keepOut);
    expect(job.designMask.filter((flag) => flag === 1)).toHaveLength(48 - job.grid.keepOut);
  });

  it.each([1, 2] as const)('integrates a face pressure with the shape functions (C3D%s)', (order) => {
    const model = meshStudyModel({ load: 'pressure', order: order === 1 ? 1 : 2 });
    const job = jobOf(model);
    // 2 MPa over the 2 x 2 face at x = 8, positive into the material: 8 N along -x
    expect(total(job, 0)).toBeCloseTo(-8, 10);
    expect(total(job, 1)).toBeCloseTo(0, 10);
    expect(total(job, 2)).toBeCloseTo(0, 10);
    const dofs = job.loadCases[0]?.dofs ?? [];
    // x component only: the 4 corners of the face, or (quadratic) its 4 + 1 mid-edge nodes
    expect(dofs.length).toBe(order === 1 ? 4 : 5);
    expect(job.elementType).toBe(order === 1 ? 'C3D4' : 'C3D10');
    expect(job.elements.length).toBe((order === 1 ? 4 : 10) * 48);
  });

  it('refuses a stale or missing mesh, unmapped sets and other materials', () => {
    const model = meshStudyModel();
    expect(refusal(model, null)).toBe('TOP_MESH_MISSING');
    const moved = remeshed(model, { ...model.mesh, mesherVersion: '2' });
    expect(moved.meshHash).not.toBe(model.meshHash);
    expect(refusal({ ...moved, studyId: model.studyId }, moved.mesh)).toBe('TOP_MESH_STALE');

    const noSupport = remeshed(model, { ...model.mesh, nodeSets: { ...model.mesh.nodeSets, [`C_${model.supportId}`]: [] } });
    const study = meshStudyOf(noSupport.doc, model.analysisId, model.studyId);
    const recreated = execute(noSupport.doc, 'delete_topology_study', { studyId: study.id });
    const again = execute(
      recreated.document,
      'create_topology_study',
      {
        analysisId: model.analysisId,
        name: 'again',
        designDomain: [model.entityId],
        dimension: 3,
        volumeFraction: 0.5,
        discretization: { kind: 'mesh' },
      },
      contextOf(noSupport.store),
    );
    const unmapped = { ...noSupport, doc: again.document, studyId: again.affected[0] ?? '' };
    expect(refusal(unmapped, noSupport.mesh)).toBe('TOP_TARGET_UNMAPPED');

    const other = execute(model.doc, 'add_box', { size: [1, 1, 1], position: [20, 0, 0], anchor: 'min' });
    const otherId = other.affected[0] ?? '';
    const extra: FeMeshArtifact = {
      ...model.mesh,
      nodes: [...model.mesh.nodes, [900, 20, 0, 0], [901, 21, 0, 0], [902, 20, 1, 0], [903, 20, 0, 1]],
      blocks: [...model.mesh.blocks, { type: 'C3D4', entityId: otherId, elements: [[900, 900, 901, 902, 903]] }],
    };
    const mixed = remeshed({ ...model, doc: other.document }, extra);
    expect(refusal({ ...mixed, studyId: model.studyId }, mixed.mesh)).toBe('TOP_MESH_STALE');
    const recreatedMixed = execute(
      mixed.doc,
      'create_topology_study',
      {
        analysisId: model.analysisId,
        name: 'mixed',
        designDomain: [model.entityId],
        dimension: 3,
        volumeFraction: 0.5,
        discretization: { kind: 'mesh' },
      },
      contextOf(mixed.store),
    );
    expect(recreatedMixed.rejected, recreatedMixed.summary).not.toBe(true);
    expect(refusal({ ...mixed, doc: recreatedMixed.document, studyId: recreatedMixed.affected[0] ?? '' }, mixed.mesh)).toBe(
      'TOP_SETUP_INVALID',
    );
  });

  it('refuses an optimizer mismatch, a keep-in region that fills the budget and reports a load on a support', () => {
    const model = meshStudyModel({ volumeFraction: 0.05 });
    // the protected clamp and tip elements alone exceed 5 % of this short bar
    expect(refusal(model)).toBe('TOP_KEEPIN_EXCEEDS_BUDGET');
    const base = meshStudyModel();
    const onSupport = remeshed(base, {
      ...base.mesh,
      nodeSets: { ...base.mesh.nodeSets, [`L_${base.loadId}`]: base.mesh.nodeSets[`C_${base.supportId}`] ?? [] },
      faceSets: {},
    });
    const recreated = execute(
      onSupport.doc,
      'create_topology_study',
      {
        analysisId: base.analysisId,
        name: 'again',
        designDomain: [base.entityId],
        dimension: 3,
        volumeFraction: 0.5,
        discretization: { kind: 'mesh' },
      },
      contextOf(onSupport.store),
    );
    const job = jobOf({ ...onSupport, doc: recreated.document, studyId: recreated.affected[0] ?? '' }, onSupport.mesh);
    expect(job.warnings.map((warning) => warning.code)).toEqual(['TOP_LOAD_ON_FIXED_DOF']);
  });

  it('carries gravity as an acceleration and the density in analysis units, and needs mma', () => {
    const oc = meshStudyModel({ load: 'gravity' });
    const built = buildTopologyMeshJob(oc.doc, meshStudyOf(oc.doc, oc.analysisId, oc.studyId), oc.mesh);
    expect(built.ok).toBe(false);
    expect(!built.ok && built.code).toBe('TOP_SETUP_INVALID');
    expect(!built.ok && built.message).toContain('optimizer mma');
    const set = execute(oc.doc, 'set_topology_settings', { studyId: oc.studyId, optimizer: 'mma' }, contextOf(oc.store));
    expect(set.rejected, set.summary).not.toBe(true);
    const job = jobOf({ ...oc, doc: set.document });
    expect(job.loadCases[0]?.gravity).toEqual([0, 0, -9810]);
    expect(job.loadCases[0]?.dofs).toEqual([]);
    // 1 g/cm^3 = 1e-9 t/mm^3 in N-mm-t-s
    expect(job.density).toBeCloseTo(1e-9, 20);
    expect(job.settings.optimizer).toBe('mma');
    const forced = jobOf(meshStudyModel());
    expect(forced.density).toBeUndefined();
    expect(forced.loadCases[0]?.gravity).toBeUndefined();
  });

  it('reads a linear inertial load as the opposite acceleration and refuses a rotation field', () => {
    const base = meshStudyModel();
    const mma = execute(base.doc, 'set_topology_settings', { studyId: base.studyId, optimizer: 'mma' }, contextOf(base.store)).document;
    const linear = jobOf({ ...base, doc: withInertialLoad(mma, base.analysisId, { vector: [0, 0, 9810] }) });
    expect(linear.loadCases[0]?.gravity).toEqual([0, 0, -9810]);
    expect(linear.density).toBeCloseTo(1e-9, 20);
    const spinning = { ...base, doc: withInertialLoad(mma, base.analysisId, { vector: [0, 0, 0], angularVelocity: [0, 0, 10] }) };
    const built = buildTopologyMeshJob(spinning.doc, meshStudyOf(spinning.doc, base.analysisId, base.studyId), base.mesh);
    expect(built.ok).toBe(false);
    expect(!built.ok && built.code).toBe('TOP_SETUP_INVALID');
    expect(!built.ok && built.message).toContain('model it as forces');
  });

  it('refuses gravity on a material without density', () => {
    const model = meshStudyModel({ load: 'gravity' });
    const mma = execute(model.doc, 'set_topology_settings', { studyId: model.studyId, optimizer: 'mma' }, contextOf(model.store));
    const doc = mma.document;
    const study = meshStudyOf(doc, model.analysisId, model.studyId);
    const materialId = doc.entities[model.entityId]?.materialId ?? '';
    const material = doc.materials[materialId];
    if (material === undefined) throw new Error('no material');
    const bare = { ...doc, materials: { ...doc.materials, [materialId]: { ...material, density: 0 } } };
    const built = buildTopologyMeshJob(bare, study, model.mesh);
    expect(built.ok).toBe(false);
    expect(!built.ok && built.message).toContain('has no density');
  });

  it('carries a min_volume objective and the projection into the job', () => {
    const model = meshStudyModel({ objective: { kind: 'min_volume', maxCompliance: 25 } });
    const projected = execute(
      model.doc,
      'set_topology_settings',
      { studyId: model.studyId, filter: { kind: 'density' }, projection: {} },
      contextOf(model.store),
    );
    const job = jobOf({ ...model, doc: projected.document });
    expect(job.objective).toEqual({ kind: 'min_volume', maxCompliance: 25 });
    expect(job.settings.optimizer).toBe('mma');
    expect(job.settings.projection).toMatchObject({ beta: 16, eta: 0.5 });
  });
});

describe('buildTopologyMeshJob on a hand-edited study', () => {
  const model = meshStudyModel();
  const study = meshStudyOf(model.doc, model.analysisId, model.studyId);
  const codeOf = (edited: typeof study, doc = model.doc): string => {
    const built = buildTopologyMeshJob(doc, edited, model.mesh);
    return built.ok ? 'ok' : built.code;
  };

  it('carries symmetry planes (sorted, unique) and the extrusion axis to the native job', () => {
    expect(jobOfStudy({ ...study, manufacturing: { symmetry: ['YZ', 'XY', 'XY'], extrusion: { axis: 'z' } } }).manufacturing).toEqual({
      symmetry: ['XY', 'YZ'],
      extrusion: 'z',
    });
    expect(jobOfStudy(study).manufacturing).toEqual({ symmetry: [] });
  });

  const jobOfStudy = (edited: typeof study): Extract<ReturnType<typeof buildTopologyMeshJob>, { ok: true }>['job'] => {
    const built = buildTopologyMeshJob(model.doc, edited, model.mesh);
    if (!built.ok) throw new Error(built.message);
    return built.job;
  };

  it('refuses what a mesh job cannot carry even when the file says so', () => {
    const withDisplacement = {
      ...study,
      objective: {
        kind: 'min_volume' as const,
        maxCompliance: 10,
        unit: 'N*mm',
        loadCaseWeights: {},
        displacementConstraints: [
          {
            label: 'tip',
            target: { entityId: model.entityId, pointsNear: [[8, 1, 1] as [number, number, number]] },
            component: 'uz' as const,
            maxDisplacement: 1,
          },
        ],
      },
    };
    expect(codeOf(withDisplacement)).toBe('TOP_SETUP_INVALID');
    const mismatch = { ...withDisplacement, objective: { ...withDisplacement.objective, displacementConstraints: [] } };
    expect(codeOf(mismatch)).toBe('TOP_OPTIMIZER_MISMATCH');
    expect(codeOf({ ...study, analysisId: 'nope' })).toBe('TOP_ANALYSIS_MISSING');
    expect(codeOf({ ...study, designDomain: ['nope'] })).toBe('TOP_DOMAIN_INVALID');
    expect(codeOf({ ...study, keepIn: [{ kind: 'entity', entityId: 'nope' }] })).toBe('TOP_REGION_OUTSIDE_DOMAIN');
    expect(
      codeOf({
        ...study,
        keepOut: [{ kind: 'box', min: [0, 0, 0], max: [1, 1, 1] }],
        keepIn: [{ kind: 'target', target: { entityId: 'nope', pointsNear: [[0, 0, 0]] }, depthVoxels: 1 }],
      }),
    ).toBe('TOP_REGION_OUTSIDE_DOMAIN');
  });

  it('reads the supports a constraint imposes', () => {
    const base = { id: 'c', name: 'c', target: { entityId: 'e' } } as const;
    expect(constrainedComponents({ ...base, kind: 'fixed' }, null)).toEqual([0, 1, 2]);
    expect(constrainedComponents({ ...base, kind: 'pinned' }, null)).toEqual([0, 1, 2]);
    expect(constrainedComponents({ ...base, kind: 'symmetry' }, 1)).toEqual([1]);
    expect(constrainedComponents({ ...base, kind: 'symmetry' }, null)).toContain('not an axis-aligned plane');
    expect(constrainedComponents({ ...base, kind: 'displacement', dofs: { ux: 0, uz: 0 } }, null)).toEqual([0, 2]);
    expect(constrainedComponents({ ...base, kind: 'displacement', dofs: { rx: 0 } }, null)).toContain('rotational');
    expect(constrainedComponents({ ...base, kind: 'displacement', dofs: { uy: 0.1 } }, null)).toContain('non-zero prescribed');
    expect(constrainedComponents({ ...base, kind: 'displacement' }, null)).toEqual([]);
  });

  it('measures the elements: median edge, wrong labels and refusals of the element lists', () => {
    const domain = meshDomainOf(model.mesh, [model.entityId]);
    if (isMeshRefusal(domain)) throw new Error(domain.message);
    // axis edges 1, face diagonals sqrt 2 and the space diagonal sqrt 3 of the Kuhn cells (cells 1 x 2 x 2)
    expect(medianEdge(domain)).toBeGreaterThan(1);
    expect(medianEdge(domain)).toBeLessThan(3);
    expect(pressureForces(domain, 0, 5, 1)).toEqual([]);
    expect(pressureForces(domain, 0, 1, 0).every(([, , value]) => value === 0)).toBe(true);
    const empty = meshDomainOf({ ...model.mesh, blocks: [] }, [model.entityId]);
    expect(isMeshRefusal(empty) && empty.code).toBe('TOP_DOMAIN_INVALID');
  });
});
