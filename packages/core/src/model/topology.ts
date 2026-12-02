/**
 * Topology optimisation data (PHY-17): studies recorded on `AnalysisCase.topology`, their recorded result summary and the artifact the
 * host stores (`FeTopologyArtifact`). Everything here is JSON-serialisable data; the optimiser itself runs outside the document.
 * @invariant lengths are in DOCUMENT units; the density field lives in the artifact store, never in the document
 */

import type { Vec3 } from './vectors';

/** A setting with its provenance (AF-31): `defaulted: true` = the named default of `source`, false = given by the caller. */
export interface NamedValue {
  readonly value: number;
  readonly source: string;
  readonly defaulted: boolean;
}

export interface NamedFlag {
  readonly value: boolean;
  readonly source: string;
  readonly defaulted: boolean;
}

/** `FeaTarget` without `intersectPlane` (structural copy: `analysis.ts` imports this module). */
export interface TopologyTarget {
  readonly entityId: string;
  readonly facesNear?: readonly Vec3[];
  readonly edgesNear?: readonly Vec3[];
  readonly pointsNear?: readonly Vec3[];
}

/** `|mean displacement of the target's mesh nodes along `component`| <= maxDisplacement` in a load case (min_volume only). */
export interface TopologyDisplacementConstraint {
  readonly label: string;
  /** Face / edge / point of a design-domain entity: the grid nodes it maps to are averaged. */
  readonly target: TopologyTarget;
  readonly component: 'ux' | 'uy' | 'uz';
  /** Largest allowed |u|, document length units. */
  readonly maxDisplacement: number;
  /** Load case name; absent = the constraint holds in every load case of the analysis. */
  readonly loadCase?: string;
}

export type TopologyObjective =
  | {
      readonly kind: 'min_compliance';
      /** Load case name -> weight; a case not listed weighs 1. */
      readonly loadCaseWeights: Readonly<Record<string, number>>;
    }
  | {
      /** Least material whose weighted compliance stays at or below `maxCompliance` (MMA only). */
      readonly kind: 'min_volume';
      readonly maxCompliance: number;
      /** Force x length unit of `maxCompliance` (the analysis unit system's, e.g. 'N*mm'). */
      readonly unit: string;
      readonly loadCaseWeights: Readonly<Record<string, number>>;
      /** Absent on studies written before displacement constraints. */
      readonly displacementConstraints?: readonly TopologyDisplacementConstraint[];
    };

export type TopologyRegion =
  | { readonly kind: 'target'; readonly target: TopologyTarget; readonly depthVoxels: number }
  | { readonly kind: 'entity'; readonly entityId: string }
  | { readonly kind: 'box'; readonly min: Vec3; readonly max: Vec3 };

export type SymmetryPlane = 'XY' | 'XZ' | 'YZ';

export type WorldAxis = 'x' | 'y' | 'z';

export interface ManufacturingConstraints {
  /** Planes through the domain AABB centre the density field is mirrored across (derived geometry only in M2). */
  readonly symmetry: readonly SymmetryPlane[];
  /** The design is uniform along this world axis (one design variable per column of voxels). */
  readonly extrusion?: { readonly axis: WorldAxis };
  /** Smallest member the layout may contain, document length units: the filter radius is raised to at least half of it. */
  readonly minMemberSize?: number;
}

/** Heaviside projection of the filtered density (density filter only): β continuation from `betaStart`, doubling every `betaEvery` iterations or on convergence, up to `beta`. */
export interface TopologyProjection {
  readonly beta: NamedValue;
  readonly eta: NamedValue;
  readonly betaStart: NamedValue;
  readonly betaEvery: NamedValue;
}

export interface TopologySettings {
  readonly penal: NamedValue;
  readonly eminRatio: NamedValue;
  readonly move: NamedValue;
  readonly changeTol: NamedValue;
  readonly maxIterations: NamedValue;
  readonly filter: { readonly kind: 'sensitivity' | 'density'; readonly radius: NamedValue };
  readonly threshold: NamedValue;
  readonly greyLimit: NamedValue;
  readonly protectLoadSupport: NamedFlag;
  readonly optimizer: 'oc' | 'mma';
  readonly projection?: TopologyProjection;
  /** Linear-solver preconditioner of a mesh study: `multigrid` (smoothed-aggregation AMG, default when absent) or `jacobi`. */
  readonly solver?: 'multigrid' | 'jacobi';
  /** Storage of the AMG coarse levels of a mesh study: `f64` (default when absent) or `mixed` (f32 values, f64 accumulation; about 10-25 % less AMG memory). */
  readonly amgPrecision?: 'f64' | 'mixed';
}

/**
 * How a study discretises its design domain: a voxel grid of `voxel` document length units, or the 05 tetrahedral mesh named by `meshHash`
 * (UNSTRUCTURED_SPEC §3). A study carries exactly one form: `voxel` (no `discretization`, every study written before TOP-U) or `discretization`.
 */
export type TopologyDiscretization =
  | { readonly kind: 'voxel'; readonly voxel: number }
  | {
      readonly kind: 'mesh';
      /** sha256 of the `fe_mesh` artifact the study optimises. */
      readonly meshHash: string;
      /** Element layers around a `target` region (keep-in / keep-out), default 1. */
      readonly depthLayers: number;
    };

interface TopologyGridSummary {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly active: number;
  readonly keepIn: number;
  readonly keepOut: number;
}

/** The `grid` of a mesh study's result: element counts of the 05 mesh (`elements` = every element of the mesh, `active` = design-domain elements). */
export interface TopologyMeshGridSummary {
  readonly kind: 'mesh';
  readonly meshHash: string;
  readonly elements: number;
  readonly active: number;
  readonly keepIn: number;
  readonly keepOut: number;
  readonly elementType: 'C3D4' | 'C3D10';
  readonly dofs: number;
}

export interface TopologyHistoryRow {
  readonly it: number;
  readonly compliance: number;
  readonly volume: number;
  readonly change: number;
}

export interface TopologySolverInfo {
  readonly job: 'topopt' | 'ts-reference';
  readonly version: string;
  readonly device: 'cpu' | 'gpu';
  readonly deterministic: boolean;
  /** Preconditioner of the native job. Mesh job: of the final solves, `jacobi` when requested or after a `TOP_SOLVER_FALLBACK` (a failed AMG setup or solve). Voxel job: the requested one (a per-solve fallback to jacobi is reported in `warnings`). */
  readonly kind?: 'multigrid' | 'jacobi';
  /** Native warnings about the linear solver or the optimiser (`TOP_SOLVER_FALLBACK`, `TOP_OC_GRAVITY`). */
  readonly warnings?: readonly { readonly code: string; readonly message: string }[];
}

/** A constraint of the final design as the solver reports it. */
export interface TopologyConstraint {
  readonly name: 'volume' | 'compliance' | 'displacement';
  /** The label of a displacement constraint. */
  readonly label?: string;
  readonly value: number;
  readonly limit: number;
  readonly satisfied: boolean;
}

export interface TopologyResultSummary {
  /** `false` = recorded WITHOUT its artifact (replay on a machine that lacks the store): state `missing`, never read as numbers. */
  readonly verified?: false;
  readonly fieldHash: string;
  readonly inputHash: string;
  readonly settingsHash: string;
  /** Voxel studies: the grid; mesh studies: the element counts of the mesh (`kind: 'mesh'`). */
  readonly grid: TopologyGridSummary | TopologyMeshGridSummary;
  readonly iterations: number;
  readonly status: 'converged' | 'max_iterations';
  readonly compliance: number;
  readonly complianceUnit: string;
  readonly perLoadCase: Readonly<Record<string, number>>;
  /** Mean xPhys over the active voxels (mesh studies: volume-weighted over the design-domain elements). */
  readonly volumeFraction: number;
  /** Mean 4 x (1 - x) over the active voxels (mesh studies: volume-weighted). */
  readonly grey: number;
  readonly thresholdedVolume: number;
  readonly volumeUnit: string;
  /** Mass in grams of the thresholded solid (`thresholdedVolume` x the domain material density); absent without a density. */
  readonly massG?: number;
  readonly history: readonly TopologyHistoryRow[];
  readonly solver: TopologySolverInfo;
  readonly optimizer: 'oc' | 'mma';
  /** The objective kind of the study and its value in the final design (compliance, or the volume fraction). */
  readonly objective: { readonly kind: TopologyObjective['kind']; readonly value: number };
  readonly constraints: readonly TopologyConstraint[];
  /** Projection β / η of the final design when the study projects. */
  readonly projection?: { readonly beta: number; readonly eta: number };
  readonly unverified: boolean;
  readonly unverifiedReasons: readonly string[];
  readonly concept: true;
}

export interface TopologyStudy {
  readonly id: string;
  readonly name: string;
  readonly analysisId: string;
  readonly dimension: 2 | 3;
  readonly plane?: SymmetryPlane;
  readonly designDomain: readonly string[];
  readonly keepIn: readonly TopologyRegion[];
  readonly keepOut: readonly TopologyRegion[];
  /** Grid spacing, document length units. Voxel studies only: absent on a mesh study (`discretization`). */
  readonly voxel?: number;
  /** Mesh studies only (absent = a voxel study with `voxel`). */
  readonly discretization?: TopologyDiscretization;
  readonly volumeFraction: number;
  readonly objective: TopologyObjective;
  readonly manufacturing: ManufacturingConstraints;
  readonly settings: TopologySettings;
  readonly result?: TopologyResultSummary;
  /** Id of the read-only iso-surface mesh derived from the recorded field. */
  readonly derivedEntityId?: string;
}

/** Grid placement carried by the artifact: `origin` is the world minimum corner, voxels are `voxel` long on the in-plane axes. */
export interface TopologyArtifactGrid extends TopologyGridSummary {
  readonly dimension: 2 | 3;
  readonly plane?: SymmetryPlane;
  readonly voxel: number;
  readonly origin: Vec3;
  /** Out-of-plane thickness of a 2D study, document units (voxel size for 3D). */
  readonly thickness: number;
}

/**
 * Artifact of one voxel optimisation (JSON; stored by the host under `sha256Hex(canonicalJson(artifact))`).
 * @invariant `xPhys` is the base64 of the little-endian float32 field, x fastest then y then z (`nx * ny * nz` values, inactive voxels 0)
 */
export interface FeTopologyArtifact {
  readonly kind: 'fe_topology';
  readonly inputHash: string;
  readonly settingsHash: string;
  readonly grid: TopologyArtifactGrid;
  readonly xPhys: string;
  readonly compliance: number;
  readonly perLoadCase: Readonly<Record<string, number>>;
  readonly iterations: number;
  readonly status: 'converged' | 'max_iterations';
  readonly history: readonly TopologyHistoryRow[];
  readonly solver: TopologySolverInfo;
  /** Solver facts of V1 runs (absent on artifacts written before them: OC, the volume constraint alone). */
  readonly optimizer?: 'oc' | 'mma';
  readonly constraints?: readonly TopologyConstraint[];
  readonly projection?: { readonly beta: number; readonly eta: number };
}

/**
 * Artifact of one optimisation on the 05 tetrahedral mesh `meshHash` (TOP-U): a distinct `kind`, so readers of the voxel `fe_topology` field
 * (implicit bodies, rebuild) never see it.
 * @invariant `xPhys` is the base64 of the little-endian float32 density of every element of the mesh in mesh order (blocks in order, elements in
 *   block order); elements outside the design domain hold 1
 */
export interface FeTopologyMeshArtifact extends Omit<FeTopologyArtifact, 'kind' | 'grid'> {
  readonly kind: 'fe_topology_mesh';
  readonly meshHash: string;
  readonly grid: TopologyMeshGridSummary;
}
