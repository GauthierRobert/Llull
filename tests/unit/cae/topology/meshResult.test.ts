/** Mesh-study results (TOP-U U2): record_topology_result on an element field, trust, report, check, suggest_rebuild, compare and the iso-surface (VC-TOP-U07). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CommandResult } from '@core/commands/types';
import type { FeMeshArtifact } from '@core/model/analysis';
import type { FeTopologyMeshArtifact } from '@core/model/topology';
import type { CadDocument, MeshData, MeshSolidEntity } from '@core/model/types';
import { buildTopologyMeshArtifact, buildTopologyMeshJob, type TopologyMeshJob } from '@cae/index';
import { fieldBytes } from '@cae/topology/artifact';
import { meshDomainOf, isMeshRefusal } from '@cae/topology/meshDomain';
import { marchingMeshIso, nodalDensity } from '@cae/topology/meshIso';
import { boxTetMesh, contextOf, meshStudyModel, meshStudyOf } from './meshSupport';

type Model = ReturnType<typeof meshStudyModel>;
type Point = readonly [number, number, number];

const jobOf = (model: Model): TopologyMeshJob => {
  const built = buildTopologyMeshJob(model.doc, meshStudyOf(model.doc, model.analysisId, model.studyId), model.mesh);
  if (!built.ok) throw new Error(`${built.code}: ${built.message}`);
  return built.job;
};

const centroid = (job: TopologyMeshJob, element: number): Point => {
  const per = job.elementType === 'C3D4' ? 4 : 10;
  const sum = [0, 0, 0];
  for (let k = 0; k < 4; k += 1)
    for (let c = 0; c < 3; c += 1) sum[c] = (sum[c] ?? 0) + (job.nodes[3 * (job.elements[per * element + k] ?? 0) + c] ?? 0) / 4;
  return [sum[0] ?? 0, sum[1] ?? 0, sum[2] ?? 0];
};

/** The solid of the cantilever up to x = 4: a stand-in for a solver output (density 1 where the element centroid has x < 4). */
const half = (c: Point): number => (c[0] < 4 ? 1 : 0);

interface Solved {
  readonly model: Model;
  readonly hash: string;
  readonly artifact: FeTopologyMeshArtifact;
  readonly result: CommandResult;
}

function solve(model: Model, density: (c: Point) => number = half): Solved {
  const job = jobOf(model);
  const values = Array.from({ length: job.grid.elements }, (_, e) => density(centroid(job, e)));
  const artifact = buildTopologyMeshArtifact(
    job,
    fieldBytes(values),
    {
      compliance: 12.5,
      perLoadCase: { LC1: 12.5 },
      iterations: 40,
      status: 'converged',
      history: [
        { it: 1, compliance: 20, volume: 0.5, change: 0.2 },
        { it: 40, compliance: 12.5, volume: 0.5, change: 0.005 },
      ],
      device: 'cpu',
      deterministic: true,
      version: 'test',
      optimizer: 'oc',
    },
    'topopt',
  );
  if (typeof artifact === 'string') throw new Error(artifact);
  const hash = model.store.put(artifact);
  const result = execute(model.doc, 'record_topology_result', { studyId: model.studyId, fieldHash: hash }, contextOf(model.store));
  return { model: { ...model, doc: result.document }, hash, artifact, result };
}

const derivedOf = (solved: Solved): MeshSolidEntity => {
  const id = meshStudyOf(solved.model.doc, solved.model.analysisId, solved.model.studyId).derivedEntityId ?? '';
  return solved.model.doc.entities[id] as MeshSolidEntity;
};

/** Directed and undirected edge multiplicities of a triangle mesh. */
function edges(mesh: MeshData): { readonly directed: Map<string, number>; readonly undirected: Map<string, number> } {
  const directed = new Map<string, number>();
  const undirected = new Map<string, number>();
  for (let t = 0; t < mesh.indices.length; t += 3)
    for (let k = 0; k < 3; k += 1) {
      const a = mesh.indices[t + k] ?? 0;
      const b = mesh.indices[t + ((k + 1) % 3)] ?? 0;
      directed.set(`${a}>${b}`, (directed.get(`${a}>${b}`) ?? 0) + 1);
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      undirected.set(key, (undirected.get(key) ?? 0) + 1);
    }
  return { directed, undirected };
}

/** Volume enclosed by a consistently oriented triangle mesh (divergence theorem; positive when the normals point outward). */
function enclosedVolume(mesh: MeshData): number {
  let sum = 0;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => (mesh.indices[t + k] ?? 0) * 3);
    const p = (i: number): number[] => [mesh.positions[i] ?? 0, mesh.positions[i + 1] ?? 0, mesh.positions[i + 2] ?? 0];
    const [u, v, w] = [p(a ?? 0), p(b ?? 0), p(c ?? 0)] as [number[], number[], number[]];
    sum +=
      ((u[0] ?? 0) * ((v[1] ?? 0) * (w[2] ?? 0) - (v[2] ?? 0) * (w[1] ?? 0)) -
        (u[1] ?? 0) * ((v[0] ?? 0) * (w[2] ?? 0) - (v[2] ?? 0) * (w[0] ?? 0)) +
        (u[2] ?? 0) * ((v[0] ?? 0) * (w[1] ?? 0) - (v[1] ?? 0) * (w[0] ?? 0))) /
      6;
  }
  return sum;
}

describe('record_topology_result on a mesh study', () => {
  const model = meshStudyModel();

  it('recomputes the volume-weighted summary from the artifact and derives a closed iso-surface', () => {
    const before = JSON.stringify(model.doc);
    const solved = solve(model);
    expect(JSON.stringify(model.doc)).toBe(before);
    expect(solved.result.rejected, solved.result.summary).not.toBe(true);
    const study = meshStudyOf(solved.model.doc, model.analysisId, model.studyId);
    const result = study.result;
    expect(result?.grid).toMatchObject({
      kind: 'mesh',
      meshHash: model.meshHash,
      elements: 48,
      active: 48,
      elementType: 'C3D4',
      dofs: 108,
    });
    expect(result?.status).toBe('converged');
    expect(result?.compliance).toBe(12.5);
    expect(result?.complianceUnit).toBe('N*mm');
    // independent volume weighting: the elements with centroid x < 4 hold half of the bar
    const job = jobOf(model);
    const domain = meshDomainOf(model.mesh, [model.entityId]);
    if (isMeshRefusal(domain)) throw new Error(domain.message);
    const volume = Array.from(domain.volumes).reduce((s, v) => s + v, 0);
    const solid = Array.from(domain.volumes).reduce((s, v, e) => s + (centroid(job, e)[0] < 4 ? v : 0), 0);
    expect(volume).toBeCloseTo(32, 9);
    expect(result?.volumeFraction).toBeCloseTo(solid / volume, 9);
    expect(result?.thresholdedVolume).toBeCloseTo(solid, 9);
    expect(result?.grey).toBe(0);
    expect(result?.massG).toBeCloseTo(solid * 0.001, 12);
    expect(solved.result.affected).toEqual([model.studyId, study.derivedEntityId]);
    const entity = derivedOf(solved);
    expect(entity.kind).toBe('mesh');
    expect(entity.layerId).toBe('layer-topology');
    expect(solved.model.doc.order).toContain(entity.id);
    const { directed, undirected } = edges(entity.mesh);
    expect(entity.mesh.indices.length).toBeGreaterThan(0);
    expect([...undirected.values()].every((count) => count === 2)).toBe(true);
    expect([...directed.values()].every((count) => count === 1)).toBe(true);
    expect(enclosedVolume(entity.mesh)).toBeGreaterThan(8);
    expect(enclosedVolume(entity.mesh)).toBeLessThan(24);
    // re-recording replaces the iso-surface in place (same id)
    const again = execute(
      solved.model.doc,
      'record_topology_result',
      { studyId: model.studyId, fieldHash: solved.hash },
      contextOf(model.store),
    );
    expect(meshStudyOf(again.document, model.analysisId, model.studyId).derivedEntityId).toBe(study.derivedEntityId);
  });

  it('refuses an unknown artifact, a stale one, a forged summary, a missing mesh and a field outside [0, 1]', () => {
    const unknown = execute(
      model.doc,
      'record_topology_result',
      { studyId: model.studyId, fieldHash: 'a'.repeat(64) },
      contextOf(model.store),
    );
    expect(unknown.error?.code).toBe('TOP_ARTIFACT_NOT_FOUND');
    expect(unknown.document).toBe(model.doc);
    const solved = solve(model);
    const changed = execute(model.doc, 'set_topology_settings', { studyId: model.studyId, penal: 4 }, contextOf(model.store));
    const stale = execute(
      changed.document,
      'record_topology_result',
      { studyId: model.studyId, fieldHash: solved.hash },
      contextOf(model.store),
    );
    expect(stale.error?.code).toBe('TOP_RESULT_STALE');
    const forged = execute(
      model.doc,
      'record_topology_result',
      {
        studyId: model.studyId,
        fieldHash: solved.hash,
        summary: { ...(meshStudyOf(solved.model.doc, model.analysisId, model.studyId).result as object), compliance: 1 },
      },
      contextOf(model.store),
    );
    expect(forged.error?.code).toBe('TOP_SUMMARY_MISMATCH');
    const bare = { ...contextOf(model.store), feaArtifacts: { get: (hash: string) => (hash === solved.hash ? solved.artifact : null) } };
    const noMesh = execute(model.doc, 'record_topology_result', { studyId: model.studyId, fieldHash: solved.hash }, bare);
    expect(noMesh.error?.code).toBe('TOP_ARTIFACT_NOT_FOUND');
    expect(noMesh.summary).toContain('fe_mesh artifact');
    const job = jobOf(model);
    expect(buildTopologyMeshArtifact(job, fieldBytes(new Array(48).fill(2)), solved.artifact as never, 'topopt')).toContain(
      'densities in [0, 1]',
    );
    const short = { ...solved.artifact, grid: { ...solved.artifact.grid, elements: 47 } };
    const shortHash = model.store.put(short);
    const mismatch = execute(model.doc, 'record_topology_result', { studyId: model.studyId, fieldHash: shortHash }, contextOf(model.store));
    expect(mismatch.error?.code).toBe('TOP_SUMMARY_MISMATCH');
    const otherMesh = model.store.put({ ...solved.artifact, meshHash: 'b'.repeat(64) });
    expect(
      execute(model.doc, 'record_topology_result', { studyId: model.studyId, fieldHash: otherMesh }, contextOf(model.store)).error?.code,
    ).toBe('TOP_SUMMARY_MISMATCH');
  });

  it('keeps no iso-surface when no element reaches the threshold and removes a former one', () => {
    const solved = solve(model);
    const empty = solve(model, () => 0);
    expect(derivedOf(empty)).toBeUndefined();
    expect(empty.result.summary).toContain('no element reaches the threshold');
    const hash = empty.hash;
    const replaced = execute(
      solved.model.doc,
      'record_topology_result',
      { studyId: model.studyId, fieldHash: hash },
      contextOf(model.store),
    );
    expect(meshStudyOf(replaced.document, model.analysisId, model.studyId).derivedEntityId).toBeUndefined();
    expect(Object.keys(replaced.document.entities)).not.toContain(derivedOf(solved).id);
  });
});

describe('queries on a solved mesh study', () => {
  const model = meshStudyModel();
  const solved = solve(model);
  const ctx = contextOf(model.store);
  const query = (doc: CadDocument, name: string, params: Record<string, unknown>, context = ctx): CommandResult =>
    execute(doc, name, params, context);

  it('reports the mesh grid, the volume-weighted numbers and the rules', () => {
    const report = query(solved.model.doc, 'topology_report', { studyId: model.studyId });
    const data = report.data as {
      state: string;
      study: Record<string, unknown>;
      result: { grid: Record<string, unknown> };
      rules: string[];
    };
    expect(data.state).toBe('solved');
    expect(data.study['discretization']).toEqual({ kind: 'mesh', meshHash: model.meshHash, depthLayers: 1 });
    expect(data.study['voxel']).toBeUndefined();
    expect(data.result.grid['kind']).toBe('mesh');
    expect(data.rules[0]).toContain('one design variable per element');
    expect(report.summary).toContain('solved');
    const unsolved = query(model.doc, 'topology_report', { studyId: model.studyId });
    expect((unsolved.data as { state: string }).state).toBe('unsolved');
    // without the artifacts the record cannot be verified: no numbers
    const missing = query(
      solved.model.doc,
      'topology_report',
      { studyId: model.studyId },
      contextOf({ ...model.store, port: { get: () => null } }),
    );
    expect((missing.data as { state: string; result: unknown }).result).toBeNull();
  });

  it('turns stale when the settings change and untrusted when the record differs from its artifact', () => {
    const changed = execute(solved.model.doc, 'set_topology_settings', { studyId: model.studyId, penal: 4 }, ctx);
    expect((query(changed.document, 'topology_report', { studyId: model.studyId }).data as { state: string }).state).toBe('stale');
    const study = meshStudyOf(solved.model.doc, model.analysisId, model.studyId);
    const tampered = JSON.parse(JSON.stringify(solved.model.doc)) as CadDocument;
    const stored = tampered.analysis?.cases[model.analysisId]?.topology?.[model.studyId] as { result: { compliance: number } };
    stored.result.compliance = 1;
    expect(study.result?.compliance).toBe(12.5);
    expect((query(tampered, 'topology_report', { studyId: model.studyId }).data as { state: string }).state).toBe('untrusted');
  });

  it('checks the mesh, the grading and the set-up, and relays a load on a support', () => {
    const unsolvedCheck = query(model.doc, 'check_topology', { studyId: model.studyId }).data as { items: { code: string }[] };
    expect(unsolvedCheck.items.map((item) => item.code)).toEqual(['TOP_RESULT_MISSING']);
    const checked = query(solved.model.doc, 'check_topology', { studyId: model.studyId }).data as {
      items: { code: string }[];
      state: string;
    };
    expect(checked.state).toBe('solved');
    expect(checked.items.map((item) => item.code)).toContain('TOP_REBUILD_MISSING');
    expect(checked.items.map((item) => item.code)).not.toContain('TOP_MESH_STALE');
    const moved = execute(
      solved.model.doc,
      'record_fe_mesh',
      { analysisId: model.analysisId, summary: { meshHash: 'c'.repeat(64), inputHash: 'x' } },
      ctx,
    );
    const stale = query(moved.rejected === true ? solved.model.doc : moved.document, 'check_topology', { studyId: model.studyId }).data as {
      items: { code: string }[];
    };
    expect(stale.items.length).toBeGreaterThan(0);
    const graded = meshStudyModel({ warp: ([x, y, z]) => [8 * (x / 8) ** 5, y, z], cells: [8, 1, 1] });
    const gradedItems = query(graded.doc, 'check_topology', { studyId: graded.studyId }, contextOf(graded.store)).data as {
      items: { code: string }[];
    };
    expect(gradedItems.items.map((item) => item.code)).toContain('TOP_MESH_GRADED');
    const small = execute(model.doc, 'set_topology_settings', { studyId: model.studyId, filter: { radius: 0.01 } }, ctx);
    const smallItems = query(small.document, 'check_topology', { studyId: model.studyId }).data as { items: { code: string }[] };
    expect(smallItems.items.map((item) => item.code)).toContain('TOP_FILTER_TOO_SMALL');
    const gone = query(graded.doc, 'check_topology', { studyId: graded.studyId }, contextOf({ ...graded.store, port: { get: () => null } }))
      .data as { items: { code: string }[] };
    expect(gone.items.map((item) => item.code)).toContain('TOP_MESH_MISSING');
  });

  it('suggests the section loops of the thresholded field and refuses a plane that misses the domain', () => {
    const suggested = query(solved.model.doc, 'suggest_rebuild', { studyId: model.studyId, tolerance: 0.1, minLoopArea: 1 });
    const defaults = query(solved.model.doc, 'suggest_rebuild', { studyId: model.studyId }).data as {
      tolerance: number;
      minLoopArea: number;
    };
    // the defaults are one median element edge and four squared edges (document units)
    expect(defaults.minLoopArea).toBeCloseTo(4 * defaults.tolerance ** 2, 12);
    expect(suggested.rejected, suggested.summary).not.toBe(true);
    const data = suggested.data as {
      plane: string;
      placement: { depth: number | null };
      loops: { orientation: string; area: number; points: number[][] }[];
      widthSamples: { width: number }[];
      enclosedFraction: number;
    };
    expect(data.plane).toBe('XY');
    expect(data.placement.depth).toBeNull();
    const outer = data.loops.filter((loop) => loop.orientation === 'outer');
    expect(outer).toHaveLength(1);
    // the section at z = 1 of the 8 x 2 bar, solid for x < 4 (half an element of slack on the iso-line)
    expect(outer[0]?.area).toBeGreaterThan(6);
    expect(outer[0]?.area).toBeLessThan(10);
    expect(data.widthSamples.length).toBeGreaterThan(0);
    expect(data.enclosedFraction).toBeGreaterThan(0.3);
    const xz = query(solved.model.doc, 'suggest_rebuild', { studyId: model.studyId, plane: 'XZ', offset: 0.5 });
    expect((xz.data as { plane: string }).plane).toBe('XZ');
    expect(query(solved.model.doc, 'suggest_rebuild', { studyId: model.studyId, offset: 100 }).error?.code).toBe('TOP_SETUP_INVALID');
    expect(query(model.doc, 'suggest_rebuild', { studyId: model.studyId }).error?.code).toBe('TOP_RESULT_MISSING');
    expect(query(solved.model.doc, 'suggest_rebuild', { studyId: model.studyId, tolerance: -1 }).error?.code).toBe('TOP_SETUP_INVALID');
  });

  it('compares a rebuilt solid with the optimum by volume-weighted IoU', () => {
    const rebuilt = execute(solved.model.doc, 'add_box', { size: [4, 2, 2], position: [0, 0, 0], anchor: 'min' });
    const rebuiltId = rebuilt.affected[0] ?? '';
    const same = query(rebuilt.document, 'compare_to_topology', { studyId: model.studyId, entityId: rebuiltId });
    expect(same.rejected, same.summary).not.toBe(true);
    const data = same.data as { iou: number; volumeRatio: number; rebuildVoxels: number; optimumVoxels: number; codes: string[] };
    expect(data.iou).toBeCloseTo(1, 12);
    expect(data.volumeRatio).toBeCloseTo(1, 12);
    expect(data.rebuildVoxels).toBe(data.optimumVoxels);
    expect(data.codes).toContain('TOP_REBUILD_NOT_ANALYSED');
    const far = execute(solved.model.doc, 'add_box', { size: [1, 1, 1], position: [6, 0, 0], anchor: 'min' });
    const apart = query(far.document, 'compare_to_topology', { studyId: model.studyId, entityId: far.affected[0] ?? '' });
    expect((apart.data as { iou: number }).iou).toBe(0);
    expect(query(solved.model.doc, 'compare_to_topology', { studyId: model.studyId, entityId: 'nope' }).error?.code).toBe(
      'TOP_DOMAIN_INVALID',
    );
    const check = query(rebuilt.document, 'check_topology', { studyId: model.studyId, rebuildEntityIds: [rebuiltId] }).data as {
      items: { code: string }[];
    };
    expect(check.items.map((item) => item.code)).toContain('TOP_REBUILD_NOT_ANALYSED');
    expect(check.items.map((item) => item.code)).not.toContain('TOP_REBUILD_MISSING');
  });
});

describe('VC-TOP-U07: the iso-surface of a curved domain is closed', () => {
  /** A quarter ring r in [5, 8], 0..90 degrees, z in [0, 2]: the structured grid warped into polar coordinates. */
  const ring = (order: 1 | 2): FeMeshArtifact =>
    boxTetMesh({
      entityId: 'ring',
      size: [3, 1, 2],
      cells: [4, 6, 2],
      order,
      supportId: 's',
      loadId: 'l',
      warp: ([x, y, z]) => [(5 + x) * Math.cos(y * (Math.PI / 2)), (5 + x) * Math.sin(y * (Math.PI / 2)), z],
    });

  it.each([1, 2] as const)('is watertight, consistently oriented and brackets the thresholded volume (C3D%s)', (order) => {
    const mesh = ring(order === 1 ? 1 : 2);
    const domain = meshDomainOf(mesh, ['ring']);
    if (isMeshRefusal(domain)) throw new Error(domain.message);
    const per = domain.nodesPerElement;
    // a smooth density: solid near the inner wall and the lower end, with the iso-line inside the domain and across the boundary
    const field = new Float32Array(domain.count).map((_, e) => {
      const [x, y, z] = [0, 1, 2].map((k) => domain.centroids[3 * e + k] ?? 0) as [number, number, number];
      return Math.min(1, Math.max(0, 0.5 + 0.5 * Math.cos((Math.hypot(x, y) - 5) * 1.2) - 0.15 * z + 0.3 * Math.atan2(y, x)));
    });
    const threshold = 0.5;
    const surface = marchingMeshIso(domain, field, threshold, 1);
    expect(surface.indices.length).toBeGreaterThan(0);
    const { directed, undirected } = edges(surface);
    expect(
      [...undirected.values()].every((count) => count === 2),
      'every edge is shared by exactly two triangles',
    ).toBe(true);
    expect(
      [...directed.values()].every((count) => count === 1),
      'orientation is consistent',
    ).toBe(true);
    // the enclosed volume lies between the elements that are solid at every corner and those solid at some corner
    const nodal = nodalDensity(domain, field);
    let low = 0;
    let high = 0;
    for (let e = 0; e < domain.count; e += 1) {
      const values = [0, 1, 2, 3].map((k) => nodal[domain.elements[per * e + k] ?? 0] ?? 0);
      if (values.every((v) => v > threshold)) low += domain.volumes[e] ?? 0;
      if (values.some((v) => v > threshold)) high += domain.volumes[e] ?? 0;
    }
    const enclosed = enclosedVolume(surface);
    expect(enclosed).toBeGreaterThan(low);
    expect(enclosed).toBeLessThan(high);
    // deterministic: the same field gives the same mesh, vertex for vertex
    expect(marchingMeshIso(domain, field, threshold, 1)).toEqual(surface);
    // the surface is the domain boundary where the field is solid: a boundary face with all corners solid appears with its three corners
    const keys = new Set<string>();
    for (let t = 0; t < surface.indices.length; t += 3) {
      const corners = [0, 1, 2].map((k) => (surface.indices[t + k] ?? 0) * 3);
      keys.add(
        corners
          .map((i) => [0, 1, 2].map((c) => (surface.positions[i + c] ?? 0).toFixed(6)).join(','))
          .sort()
          .join('|'),
      );
    }
    const faces = new Map<string, number[]>();
    for (let e = 0; e < domain.count; e += 1)
      for (const [i, j, k] of [
        [1, 2, 3],
        [0, 2, 3],
        [0, 1, 3],
        [0, 1, 2],
      ] as const) {
        const nodes = [i, j, k].map((slot) => domain.elements[per * e + slot] ?? 0).sort((a, b) => a - b);
        faces.set(nodes.join(','), [...(faces.get(nodes.join(',')) ?? []), e]);
      }
    let checked = 0;
    for (const [key, owners] of faces) {
      if (owners.length !== 1) continue;
      const nodes = key.split(',').map(Number);
      if (!nodes.every((n) => (nodal[n] ?? 0) > threshold)) continue;
      const corner = (n: number): string => [0, 1, 2].map((c) => (domain.nodes[3 * n + c] ?? 0).toFixed(6)).join(',');
      expect(keys.has(nodes.map(corner).sort().join('|')), `boundary face ${key} of the solid is part of the surface`).toBe(true);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(0);
  });
});
