/** Fixtures of the unstructured (mesh) topology tests: a synthetic tetrahedral 05 mesh of a box, the analysis around it and an in-memory artifact store. */
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import type { FeArtifactPort, FeMeshArtifact } from '@core/model/analysis';
import type { MeshStudy } from '@cae/index';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { canonicalJson } from '@lib/canonicalJson';
import { sha256Hex } from '@lib/sha256';
import { analysisInputHash, meshSummary } from '@cae/index';

export interface MeshStore {
  readonly port: FeArtifactPort;
  put(artifact: NonNullable<ReturnType<FeArtifactPort['get']>>): string;
}

/** In-memory artifact store keyed by the sha256 of the canonical JSON, like the host's. */
export function meshStore(): MeshStore {
  const stored = new Map<string, NonNullable<ReturnType<FeArtifactPort['get']>>>();
  return {
    port: { get: (hash) => stored.get(hash) ?? null },
    put: (artifact) => {
      const hash = sha256Hex(canonicalJson(artifact));
      stored.set(hash, artifact);
      return hash;
    },
  };
}

export const contextOf = (store: MeshStore): ExecutionContext => ({ ...defaultContext(), feaArtifacts: store.port });

/** The six tetrahedra of the unit cube along its main diagonal (Kuhn triangulation: conforming between neighbouring cells). */
const KUHN: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];

type Vec = readonly [number, number, number];

const tetVolume = (a: Vec, b: Vec, c: Vec, d: Vec): number => {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const w = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
  return (
    ((u[0] ?? 0) * ((v[1] ?? 0) * (w[2] ?? 0) - (v[2] ?? 0) * (w[1] ?? 0)) -
      (u[1] ?? 0) * ((v[0] ?? 0) * (w[2] ?? 0) - (v[2] ?? 0) * (w[0] ?? 0)) +
      (u[2] ?? 0) * ((v[0] ?? 0) * (w[1] ?? 0) - (v[1] ?? 0) * (w[0] ?? 0))) /
    6
  );
};

/** Corner-face triples (0-based) of the CalculiX face labels 1..4. */
const FACE_CORNERS: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [0, 3, 1],
  [1, 3, 2],
  [2, 3, 0],
];
const MID_PAIRS: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 2],
  [2, 0],
  [0, 3],
  [1, 3],
  [2, 3],
];

export interface BoxMeshOptions {
  readonly entityId: string;
  /** Box [lx, ly, lz] starting at the origin. */
  readonly size: readonly [number, number, number];
  readonly cells: readonly [number, number, number];
  readonly order: 1 | 2;
  /** Support set `C_<id>` = nodes on x = 0; load set `L_<id>` = nodes (and face set: faces) on x = lx. */
  readonly supportId: string;
  readonly loadId: string;
  /** Maps a node position of the structured grid (before the order-2 mid nodes) to a new position (curved domains). */
  readonly warp?: (p: Vec) => Vec;
  readonly unitSystem?: FeMeshArtifact['unitSystem'];
}

/** A conforming tetrahedral mesh of a box (6 tets per cell; C3D10 with straight mid-side nodes) with the target sets of a support at x = 0 and a load at x = lx. */
export function boxTetMesh(options: BoxMeshOptions): FeMeshArtifact {
  const { size, cells, entityId, supportId, loadId } = options;
  const warp = options.warp ?? ((p: Vec): Vec => p);
  const nodes: [number, number, number, number][] = [];
  const at = (i: number, j: number, k: number): number => 1 + i + (cells[0] + 1) * (j + (cells[1] + 1) * k);
  for (let k = 0; k <= cells[2]; k += 1)
    for (let j = 0; j <= cells[1]; j += 1)
      for (let i = 0; i <= cells[0]; i += 1) {
        const [x, y, z] = warp([(size[0] * i) / cells[0], (size[1] * j) / cells[1], (size[2] * k) / cells[2]]);
        nodes.push([at(i, j, k), x, y, z]);
      }
  const position = (id: number): Vec => [nodes[id - 1]?.[1] ?? 0, nodes[id - 1]?.[2] ?? 0, nodes[id - 1]?.[3] ?? 0];
  const mids = new Map<string, number>();
  const mid = (a: number, b: number): number => {
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    let id = mids.get(key);
    if (id === undefined) {
      id = nodes.length + 1;
      const [p, q] = [position(a), position(b)];
      nodes.push([id, (p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]);
      mids.set(key, id);
    }
    return id;
  };
  const elements: number[][] = [];
  for (let k = 0; k < cells[2]; k += 1)
    for (let j = 0; j < cells[1]; j += 1)
      for (let i = 0; i < cells[0]; i += 1)
        for (const order of KUHN) {
          const cursor = [i, j, k];
          const path = [at(i, j, k)];
          for (const axis of order) {
            cursor[axis] = (cursor[axis] ?? 0) + 1;
            path.push(at(cursor[0] ?? 0, cursor[1] ?? 0, cursor[2] ?? 0));
          }
          let corners = path;
          if (tetVolume(position(corners[0] ?? 0), position(corners[1] ?? 0), position(corners[2] ?? 0), position(corners[3] ?? 0)) < 0)
            corners = [corners[0] ?? 0, corners[2] ?? 0, corners[1] ?? 0, corners[3] ?? 0];
          const row = [elements.length + 1, ...corners];
          if (options.order === 2) for (const [a, b] of MID_PAIRS) row.push(mid(corners[a] ?? 0, corners[b] ?? 0));
          elements.push(row);
        }
  const onPlane = (id: number, axis: number, value: number): boolean =>
    Math.abs((position(id)[axis] ?? 0) - value) < 1e-9 * Math.max(...size);
  const loadFaces: [number, number][] = [];
  for (const row of elements)
    FACE_CORNERS.forEach((face, index) => {
      if (face.every((corner) => onPlane(row[1 + corner] ?? 0, 0, warp([size[0], 0, 0])[0]))) loadFaces.push([row[0] ?? 0, index + 1]);
    });
  return {
    kind: 'fe_mesh',
    unitSystem: options.unitSystem ?? 'N-mm-t-s',
    mesher: 'test-box',
    mesherVersion: '1',
    inputHash: 'to-be-set',
    nodes,
    blocks: [{ type: options.order === 1 ? 'C3D4' : 'C3D10', entityId, elements }],
    nodeSets: {
      [`C_${supportId}`]: nodes.filter((n) => onPlane(n[0], 0, warp([0, 0, 0])[0])).map((n) => n[0]),
      [`L_${loadId}`]: nodes.filter((n) => onPlane(n[0], 0, warp([size[0], 0, 0])[0])).map((n) => n[0]),
    },
    faceSets: { [`L_${loadId}`]: loadFaces },
    targets: {},
  };
}

export interface MeshModel {
  readonly doc: CadDocument;
  readonly analysisId: string;
  readonly entityId: string;
  readonly supportId: string;
  readonly loadId: string;
  readonly mesh: FeMeshArtifact;
  readonly meshHash: string;
  readonly store: MeshStore;
}

export interface MeshModelOptions {
  readonly order?: 1 | 2;
  readonly cells?: readonly [number, number, number];
  readonly size?: readonly [number, number, number];
  readonly load?: 'force' | 'pressure' | 'gravity' | 'moment';
  /** Records the mesh in the analysis (default true). */
  readonly meshed?: boolean;
  /** Moves the structured grid nodes (the planes x = 0 and x = lx must stay planes). */
  readonly warp?: BoxMeshOptions['warp'];
  /** Document length unit (default mm). The mesh stays in mm (the analysis unit system N-mm-t-s); sizes and targets are given in the document unit. */
  /** Basis of the Young's modulus (default company; typical = unverified). */
  readonly basis?: 'company' | 'typical';
  readonly units?: 'mm' | 'm' | 'in' | 'cm';
}

/** A box cantilever (clamped at x = 0, loaded at x = lx) with its analysis, a synthetic tetrahedral mesh in the store and (default) the mesh recorded. */
export function meshModel(options: MeshModelOptions = {}): MeshModel {
  const size = options.size ?? [8, 2, 2];
  const cells = options.cells ?? [8, 1, 1];
  const load = options.load ?? 'force';
  const units = options.units ?? 'mm';
  const system = { mm: 'N-mm-t-s', m: 'N-m-kg-s', in: 'lbf-in-slinch-s', cm: 'N-mm-t-s' }[units] as 'N-mm-t-s';
  /** Analysis length units (mesh coordinates) per document unit. */
  const mmPerUnit = { mm: 1, m: 1, in: 1, cm: 10 }[units];
  const docSize = size.map((x) => x / mmPerUnit);
  const material = {
    material: 'topo_unit',
    basis: 'company',
    source: { citation: 'benchmark input, not a material claim' },
    preferred: true,
  } as const;
  const loadParams =
    load === 'pressure'
      ? {
          kind: 'pressure',
          magnitude: 2,
          target: { entityId: '$dom', facesNear: [[docSize[0] ?? 0, (docSize[1] ?? 0) / 2, (docSize[2] ?? 0) / 2]] },
        }
      : load === 'moment'
        ? {
            kind: 'moment',
            vector: [0, 10, 0],
            target: { entityId: '$dom', facesNear: [[docSize[0] ?? 0, (docSize[1] ?? 0) / 2, (docSize[2] ?? 0) / 2]] },
          }
        : load === 'gravity'
          ? { kind: 'gravity', vector: [0, 0, -9810] }
          : {
              kind: 'force',
              vector: [0, 0, -1],
              distribution: 'total',
              target: { entityId: '$dom', facesNear: [[docSize[0] ?? 0, (docSize[1] ?? 0) / 2, (docSize[2] ?? 0) / 2]] },
            };
  const built = execute(createEmptyDocument(), 'build_project', {
    actions: [
      { command: 'set_units', params: { units } },
      { command: 'add_box', params: { size: docSize, position: [0, 0, 0], anchor: 'min' }, as: 'dom' },
      {
        command: 'define_material_record',
        params: {
          id: 'topo_unit',
          designation: 'benchmark E = 1000 MPa',
          specs: [],
          licence: 'company-proprietary',
          exportMarking: { regime: 'none' },
        },
      },
      {
        command: 'set_material_property',
        params: { ...material, basis: options.basis ?? 'company', property: 'E', value: 1000, unit: 'MPa' },
      },
      { command: 'set_material_property', params: { ...material, property: 'nu', value: 0.3, unit: '-' } },
      { command: 'set_material_property', params: { ...material, property: 'density', value: 1, unit: 'g/cm^3' } },
      { command: 'create_material', params: { name: 'topo_unit', density: 0.001, color: '#9aa0a6', metalness: 0, roughness: 0.6 } },
      { command: 'assign_material', params: { materialName: 'topo_unit', entityIds: ['$dom'] } },
      { command: 'create_analysis', params: { name: 'bar', analysisType: 'static', unitSystem: system, solver: 'calculix' }, as: 'an' },
      { command: 'set_part_idealization', params: { analysisId: '$an', entityId: '$dom', idealization: 'solid' } },
      {
        command: 'add_fea_constraint',
        params: {
          analysisId: '$an',
          name: 'clamp',
          kind: 'fixed',
          target: { entityId: '$dom', facesNear: [[0, (docSize[1] ?? 0) / 2, (docSize[2] ?? 0) / 2]] },
        },
      },
      { command: 'add_fea_load', params: { analysisId: '$an', name: 'tip', loadCase: 'LC1', category: 'limit', ...loadParams } },
    ],
  });
  const failed = (built.data as { steps: { ok: boolean; command: string; summary: string }[] }).steps.filter((step) => !step.ok);
  if (failed.length > 0) throw new Error(failed.map((step) => `${step.command}: ${step.summary}`).join(' | '));
  const analysis = built.document.analysis;
  const analysisId = analysis?.caseOrder[0] ?? '';
  const analysisCase = analysis?.cases[analysisId];
  const entityId = Object.keys(built.document.entities).find((id) => built.document.entities[id]?.kind === 'box') ?? '';
  const supportId = analysisCase?.constraintOrder[0] ?? '';
  const loadId = analysisCase?.loadOrder[0] ?? '';
  const mesh = {
    ...boxTetMesh({
      unitSystem: system,
      entityId,
      size,
      cells,
      order: options.order ?? 1,
      supportId,
      loadId,
      ...(options.warp === undefined ? {} : { warp: options.warp }),
    }),
    inputHash: analysisInputHash(built.document, analysisId, 'mesh'),
  };
  const store = meshStore();
  const meshHash = store.put(mesh);
  let doc = built.document;
  if (options.meshed !== false) {
    const recorded: CommandResult = execute(doc, 'record_fe_mesh', { analysisId, summary: meshSummary(mesh, meshHash) }, contextOf(store));
    if (recorded.rejected === true) throw new Error(recorded.summary);
    doc = recorded.document;
  }
  return { doc, analysisId, entityId, supportId, loadId, mesh, meshHash, store };
}

/** The model plus a mesh study (`discretization` mesh) created through the command. */
export function meshStudyModel(
  options: MeshModelOptions & { readonly volumeFraction?: number; readonly objective?: Record<string, unknown> } = {},
): MeshModel & { readonly studyId: string } {
  const model = meshModel(options);
  const created = execute(
    model.doc,
    'create_topology_study',
    {
      analysisId: model.analysisId,
      name: 'bar',
      designDomain: [model.entityId],
      dimension: 3,
      volumeFraction: options.volumeFraction ?? 0.5,
      discretization: { kind: 'mesh' },
      ...(options.objective === undefined ? {} : { objective: options.objective }),
    },
    contextOf(model.store),
  );
  if (created.rejected === true) throw new Error(created.summary);
  return { ...model, doc: created.document, studyId: created.affected[0] ?? '' };
}

export const meshStudyOf = (doc: CadDocument, analysisId: string, studyId: string): MeshStudy => {
  const study = doc.analysis?.cases[analysisId]?.topology?.[studyId];
  if (study === undefined || study.discretization?.kind !== 'mesh') throw new Error(`no mesh study ${studyId}`);
  return study as MeshStudy;
};
