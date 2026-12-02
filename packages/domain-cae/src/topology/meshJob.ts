/**
 * Solver job of a mesh study (UNSTRUCTURED_SPEC §5, §11): the pure function the host transport calls to turn the document and the 05 mesh artifact
 * into the optimiser's input: node coordinates, element lists, design mask, nodal forces per load case (face pressure integrated here), fixed dofs,
 * material and settings. Lengths are the mesh's (analysis length unit), the filter radius included.
 */

import type { FeMeshArtifact, UnitSystem } from '@core/model/analysis';
import type { SymmetryPlane, TopologyMeshGridSummary } from '@core/model/topology';
import { displayOnlyMeshIds, displayOnlyMessage } from '@core/geometry/mesh/displayOnly';
import { toMetres } from '@core/model/units';
import type { CadDocument, Vec3 } from '@core/model/types';
import { buildDeckContext, loadCasesOf, type DeckContext } from '../decks/context';
import { stressPerMpa } from '../decks/units';
import { analysisLengthMetres } from '../shared/defaults';
import { caseLoads, planeAxis } from '../decks/mechanical';
import { pointAt, unitMismatch } from './meshMath';
import { TOP_MESH_DOF_CAP } from './defaults';
import { topologyInputHash, topologySettingsHash } from './hash';
import { densityOf, elasticOf } from './material';
import { isMeshRefusal, meshDomainOf, type MeshDomain, type MeshElementType } from './meshDomain';
import { constrainedComponents, pressureForces } from './meshLoads';
import { meshRegionMasks } from './meshRegions';
import type { MeshStudy } from './model';

interface MeshLoadCase {
  readonly name: string;
  readonly weight: number;
  /** Sparse nodal force (analysis force unit): `values[i]` acts on dof `dofs[i]` (ascending). */
  readonly dofs: readonly number[];
  readonly values: readonly number[];
  /** Acceleration of the case's gravity / linear inertial loads (analysis length / time^2); absent without one. */
  readonly gravity?: Vec3;
}

export interface TopologyMeshJob {
  readonly studyId: string;
  readonly analysisId: string;
  readonly unitSystem: UnitSystem;
  readonly meshHash: string;
  readonly elementType: MeshElementType;
  /** x y z per node, analysis length unit. */
  readonly nodes: Float64Array;
  /** Node indices, 4 (C3D4) or 10 (C3D10, 05 / CalculiX mid-side order) per element. */
  readonly elements: Uint32Array;
  /** One byte per element: 0 fixed solid, 1 design, 2 keep-in, 3 keep-out. */
  readonly designMask: Uint8Array;
  /** Constrained dofs, ascending. */
  readonly fixedDofs: readonly number[];
  readonly loadCases: readonly MeshLoadCase[];
  readonly material: {
    readonly youngsModulus: number;
    readonly poisson: number;
    readonly source: string;
    readonly unverifiedReasons: readonly string[];
  };
  /** Material density in the analysis unit system (same as `material.youngsModulus`'s), present when a load case has gravity. */
  readonly density?: number;
  /** Symmetry planes (through the centre of the design-domain bounding box) and extrusion axis the native job enforces (mirrored-element pairing, column binning). */
  readonly manufacturing: { readonly symmetry: readonly SymmetryPlane[]; readonly extrusion?: 'x' | 'y' | 'z' };
  readonly volumeFraction: number;
  readonly objective: { readonly kind: 'min_compliance' } | { readonly kind: 'min_volume'; readonly maxCompliance: number };
  readonly settings: {
    readonly penal: number;
    readonly eminRatio: number;
    readonly move: number;
    readonly changeTol: number;
    readonly maxIterations: number;
    /** Effective radius in the analysis length unit: the study's, raised to half the minimum member size when that is larger. */
    readonly filter: { readonly kind: 'sensitivity' | 'density'; readonly radius: number };
    readonly threshold: number;
    readonly optimizer: 'oc' | 'mma';
    /** Preconditioner of the mesh job's linear solves (`preconditioner` key of the job: multigrid = amg). */
    readonly solver: 'multigrid' | 'jacobi';
    /** Storage of the AMG coarse levels (`amgPrecision` key of the job; absent: the native default, f64). */
    readonly amgPrecision?: 'f64' | 'mixed';
    readonly projection?: { readonly beta: number; readonly eta: number; readonly betaStart: number; readonly betaEvery: number };
  };
  readonly grid: TopologyMeshGridSummary;
  /** Facts the study set-up implies (the native job also reports `TOP_LOAD_ON_FIXED_DOF` for a load on a fixed or unattached dof). */
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
  readonly inputHash: string;
  readonly settingsHash: string;
}

interface Refusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly ids: readonly string[];
}

export type TopologyMeshJobResult = { readonly ok: true; readonly job: TopologyMeshJob } | Refusal;

const refuse = (code: string, message: string, ids: readonly string[] = []): Refusal => ({ ok: false, code, message, ids });

/** The dofs the analysis constraints fix, or the refusal. */
function supportsOf(ctx: DeckContext, domain: MeshDomain): { readonly fixed: Set<number>; readonly nodes: Set<number> } | Refusal {
  const fixed = new Set<number>();
  const nodes = new Set<number>();
  for (const id of ctx.analysis.constraintOrder) {
    const constraint = ctx.analysis.constraints[id];
    if (constraint === undefined) continue;
    const ids = Object.hasOwn(ctx.mesh.nodeSets, `C_${id}`) ? (ctx.mesh.nodeSets[`C_${id}`] ?? []) : [];
    const indices = ids.flatMap((nodeId) => domain.nodeIndex.get(nodeId) ?? []);
    if (indices.length === 0) return refuse('TOP_TARGET_UNMAPPED', `constraint '${id}' has no nodes in the mesh`, [id]);
    const components = constrainedComponents(constraint, constraint.kind === 'symmetry' ? planeAxis(ctx, ids) : null);
    if (typeof components === 'string') return refuse('TOP_SETUP_INVALID', components, [id]);
    for (const node of indices) {
      nodes.add(node);
      for (const component of components) fixed.add(3 * node + component);
    }
  }
  return { fixed, nodes };
}

/** Nodal forces of every load case (name, weight, sparse dof / value lists), or the refusal. */
function loadCasesOfStudy(
  ctx: DeckContext,
  domain: MeshDomain,
  weights: Readonly<Record<string, number>>,
): readonly MeshLoadCase[] | Refusal {
  const cases: MeshLoadCase[] = [];
  for (const { name } of loadCasesOf(ctx.analysis)) {
    const acc = caseLoads(ctx, name);
    if ('code' in acc) return refuse(acc.code, acc.message, acc.ids ?? []);
    if (acc.centrifugal.length > 0 || acc.angular.length > 0)
      return refuse(
        'TOP_SETUP_INVALID',
        `load case '${name}' has a centrifugal or angular-rate inertial load: the mesh optimiser takes a uniform acceleration (gravity or a linear inertial load), not a rotation field; model it as forces (the voxel job refuses inertial loads too)`,
        [ctx.analysisId],
      );
    const acceleration = acc.gravity.some((value) => value !== 0) ? pointAt(acc.gravity, 0) : null;
    const sums = new Map<number, number>();
    const add = (node: number, component: number, value: number): void => {
      sums.set(3 * node + component, (sums.get(3 * node + component) ?? 0) + value);
    };
    for (const [nodeId, dof, value] of acc.forces.values()) {
      const node = domain.nodeIndex.get(nodeId);
      if (node === undefined) return refuse('TOP_SETUP_INVALID', `load case '${name}' loads the unknown node ${nodeId}`, [ctx.analysisId]);
      add(node, dof - 1, value);
    }
    for (const [elementId, face, value] of acc.pressures.values()) {
      const element = domain.elementIndex.get(elementId);
      if (element === undefined)
        return refuse('TOP_SETUP_INVALID', `load case '${name}' loads the unknown element ${elementId}`, [ctx.analysisId]);
      for (const [node, component, force] of pressureForces(domain, element, face, value)) add(node, component, force);
    }
    const ordered = [...sums.entries()].filter(([, value]) => value !== 0).sort((a, b) => a[0] - b[0]);
    cases.push({
      name,
      weight: Object.hasOwn(weights, name) ? (weights[name] ?? 1) : 1,
      dofs: ordered.map(([dof]) => dof),
      values: ordered.map(([, value]) => value),
      ...(acceleration === null ? {} : { gravity: acceleration }),
    });
  }
  return cases.some((entry) => entry.dofs.length > 0 || entry.gravity !== undefined)
    ? cases
    : refuse('TOP_SETUP_INVALID', 'the analysis has no force, pressure or gravity load', [ctx.analysisId]);
}

/** Design mask: design elements, keep-in (regions and, when asked, the elements at a load or support), keep-out (wins over keep-in). */
function maskOf(
  doc: CadDocument,
  study: MeshStudy,
  domain: MeshDomain,
  lengthFactor: number,
  protectedNodes: ReadonlySet<number> | null,
): Uint8Array | Refusal {
  const keepIn = meshRegionMasks(doc, domain, lengthFactor, study.keepIn, study.discretization.depthLayers);
  if ('error' in keepIn) return refuse('TOP_REGION_OUTSIDE_DOMAIN', `keep-in region ${keepIn.index}: ${keepIn.error}`, [study.id]);
  const keepOut = meshRegionMasks(doc, domain, lengthFactor, study.keepOut, study.discretization.depthLayers);
  if ('error' in keepOut) return refuse('TOP_REGION_OUTSIDE_DOMAIN', `keep-out region ${keepOut.index}: ${keepOut.error}`, [study.id]);
  const per = domain.nodesPerElement;
  return Uint8Array.from({ length: domain.count }, (_, element) => {
    if (domain.inDesign[element] !== 1) return 0;
    if (keepOut.mask[element] === 1) return 3;
    const touches =
      protectedNodes !== null &&
      Array.from({ length: per }, (__, k) => domain.elements[per * element + k] ?? 0).some((node) => protectedNodes.has(node));
    return keepIn.mask[element] === 1 || touches ? 2 : 1;
  });
}

/** The materials of the parts that stay solid must be the design material (the job has one). */
function otherMaterial(doc: CadDocument, study: MeshStudy, domain: MeshDomain): string | null {
  const material = (id: string): string | undefined => (Object.hasOwn(doc.entities, id) ? doc.entities[id]?.materialId : undefined);
  const wanted = material(study.designDomain[0] ?? '');
  const other = [...new Set(domain.entityOf)].find((id) => !study.designDomain.includes(id) && material(id) !== wanted);
  return other ?? null;
}

const count = (mask: Uint8Array, value: number): number => mask.reduce((sum, flag) => sum + (flag === value ? 1 : 0), 0);

/**
 * Builds the job of a mesh study from the document and its mesh artifact.
 * @failure mesh other than the analysis's current one -> TOP_MESH_STALE; a block that is not a C3D4 / C3D10 tetrahedron -> TOP_MESH_UNSUPPORTED;
 *   displacement constraints, a centrifugal / angular inertial load, gravity with OC or a material without density (a moment becomes a statically equivalent force couple), a part
 *   of another material, unmapped constraints, no load -> a coded refusal (TOP_*), never a throw
 */
export function buildTopologyMeshJob(doc: CadDocument, study: MeshStudy, mesh: FeMeshArtifact | null): TopologyMeshJobResult {
  const analysisId = study.analysisId;
  const { meshHash } = study.discretization;
  if (mesh === null)
    return refuse(
      'TOP_MESH_MISSING',
      `the mesh ${meshHash.slice(0, 12)} is not in the artifact store: run fea_mesh, then create the study`,
      [analysisId],
    );
  const ctx = buildDeckContext(doc, analysisId, mesh);
  if (ctx === null) return refuse('TOP_ANALYSIS_MISSING', `no analysis '${analysisId}'`, [analysisId]);
  const units = unitMismatch(mesh, ctx.unitSystem);
  if (units !== null) return refuse('TOP_SETUP_INVALID', units, [analysisId]);
  const current = ctx.analysis.meshSummary;
  if (current === undefined || current.verified === false || current.meshHash !== meshHash)
    return refuse(
      'TOP_MESH_STALE',
      `the study's mesh ${meshHash.slice(0, 12)} is not the current mesh of analysis '${analysisId}': re-create the study on the new mesh`,
      [study.id],
    );
  if (
    study.objective.kind === 'min_volume' &&
    study.objective.displacementConstraints !== undefined &&
    study.objective.displacementConstraints.length > 0
  )
    return refuse('TOP_SETUP_INVALID', 'displacement constraints are not available on a mesh study: use a voxel study', [study.id]);
  const regionIds = [...study.keepIn, ...study.keepOut].flatMap((region) => (region.kind === 'entity' ? [region.entityId] : []));
  const lodOnly = displayOnlyMeshIds(doc, regionIds);
  if (lodOnly.length > 0) return refuse('MESH_ASSET_LOD_ONLY', displayOnlyMessage(lodOnly), lodOnly);
  const domain = meshDomainOf(mesh, study.designDomain);
  if (isMeshRefusal(domain)) return refuse(domain.code, domain.message, domain.ids);
  const elastic = elasticOf(doc, study);
  if (typeof elastic === 'string') return refuse('TOP_SETUP_INVALID', elastic, study.designDomain);
  const other = otherMaterial(doc, study, domain);
  if (other !== null)
    return refuse(
      'TOP_SETUP_INVALID',
      `part '${other}' stays solid but has another material than the design domain: the job has one material`,
      [other],
    );
  if (study.objective.kind === 'min_volume' && study.settings.optimizer !== 'mma')
    return refuse('TOP_OPTIMIZER_MISMATCH', 'the min_volume objective needs optimizer mma', [study.id]);
  if (domain.nodes.length > TOP_MESH_DOF_CAP)
    return refuse('TOP_MESH_TOO_LARGE', `${domain.nodes.length} DOFs exceed the mesh cap of ${TOP_MESH_DOF_CAP}`, [study.id]);
  const supports = supportsOf(ctx, domain);
  if ('ok' in supports) return supports;
  if (supports.fixed.size === 0)
    return refuse('TOP_SETUP_INVALID', 'the analysis has no support that fixes a degree of freedom', [analysisId]);
  const loadCases = loadCasesOfStudy(ctx, domain, study.objective.loadCaseWeights);
  if ('ok' in loadCases) return loadCases;
  const weighed = loadCases.filter((entry) => entry.gravity !== undefined);
  const density = weighed.length === 0 ? null : densityOf(doc, study, ctx.unitSystem);
  if (typeof density === 'string')
    return refuse('TOP_SETUP_INVALID', `load case '${weighed[0]?.name}' has gravity: ${density}`, [study.id]);
  if (weighed.length > 0 && study.settings.optimizer !== 'mma')
    return refuse(
      'TOP_SETUP_INVALID',
      `load case '${weighed[0]?.name}' has a gravity or inertial load: the weight term has a positive sensitivity that OC clamps, so a mesh study with gravity needs optimizer mma (set_topology_settings)`,
      [study.id],
    );
  const lengthFactor = toMetres(doc, 1) / analysisLengthMetres(ctx.unitSystem);
  const protectedNodes = new Set<number>(supports.nodes);
  for (const loadCase of loadCases) for (const dof of loadCase.dofs) protectedNodes.add(Math.floor(dof / 3));
  const designMask = maskOf(doc, study, domain, lengthFactor, study.settings.protectLoadSupport.value ? protectedNodes : null);
  if ('ok' in designMask) return designMask;
  const keepInCount = count(designMask, 2);
  const volumeOf = (flag: (element: number) => boolean): number =>
    Array.from(domain.volumes).reduce((sum, v, element) => sum + (flag(element) ? v : 0), 0);
  const keepInVolume = volumeOf((element) => designMask[element] === 2);
  const budget = study.volumeFraction * volumeOf((element) => domain.inDesign[element] === 1);
  if (keepInVolume >= budget)
    return refuse(
      'TOP_KEEPIN_EXCEEDS_BUDGET',
      `${keepInCount} keep-in elements (regions and protected load / support elements) hold ${keepInVolume} of the volume budget ${budget} (mesh length unit cubed)`,
      [study.id],
    );
  const fixedDofs = [...supports.fixed].sort((a, b) => a - b);
  const warnings: { code: string; message: string }[] = [];
  for (const loadCase of loadCases) {
    const onFixed = loadCase.dofs.filter((dof, i) => supports.fixed.has(dof) && (loadCase.values[i] ?? 0) !== 0);
    if (onFixed.length > 0)
      warnings.push({
        code: 'TOP_LOAD_ON_FIXED_DOF',
        message: `load case '${loadCase.name}' has ${onFixed.length} loaded dof(s) that a support fixes: that force goes into the support`,
      });
  }
  const { settings } = study;
  const minMember = study.manufacturing.minMemberSize;
  const radiusDoc = minMember === undefined ? settings.filter.radius.value : Math.max(settings.filter.radius.value, minMember / 2);
  const { projection } = settings;
  const nodeCount = domain.nodes.length / 3;
  const job: TopologyMeshJob = {
    studyId: study.id,
    analysisId,
    unitSystem: ctx.unitSystem,
    meshHash,
    elementType: domain.elementType,
    nodes: domain.nodes,
    elements: domain.elements,
    designMask,
    fixedDofs,
    loadCases,
    material: {
      youngsModulus: elastic.E * stressPerMpa(ctx.unitSystem),
      poisson: elastic.nu,
      source: elastic.source,
      unverifiedReasons: elastic.unverifiedReasons,
    },
    ...(density === null ? {} : { density }),
    manufacturing: {
      symmetry: [...new Set(study.manufacturing.symmetry)].sort(),
      ...(study.manufacturing.extrusion === undefined ? {} : { extrusion: study.manufacturing.extrusion.axis }),
    },
    volumeFraction: study.volumeFraction,
    objective:
      study.objective.kind === 'min_volume'
        ? { kind: 'min_volume', maxCompliance: study.objective.maxCompliance }
        : { kind: 'min_compliance' },
    settings: {
      penal: settings.penal.value,
      eminRatio: settings.eminRatio.value,
      move: settings.move.value,
      changeTol: settings.changeTol.value,
      maxIterations: settings.maxIterations.value,
      filter: { kind: settings.filter.kind, radius: radiusDoc * lengthFactor },
      threshold: settings.threshold.value,
      optimizer: settings.optimizer,
      solver: settings.solver ?? 'multigrid',
      ...(settings.amgPrecision === undefined ? {} : { amgPrecision: settings.amgPrecision }),
      ...(projection === undefined
        ? {}
        : {
            projection: {
              beta: projection.beta.value,
              eta: projection.eta.value,
              betaStart: projection.betaStart.value,
              betaEvery: projection.betaEvery.value,
            },
          }),
    },
    grid: {
      kind: 'mesh',
      meshHash,
      elements: domain.count,
      active: domain.designCount,
      keepIn: keepInCount,
      keepOut: count(designMask, 3),
      elementType: domain.elementType,
      dofs: 3 * nodeCount,
    },
    warnings,
    inputHash: topologyInputHash(doc, study),
    settingsHash: topologySettingsHash(settings),
  };
  return { ok: true, job };
}
