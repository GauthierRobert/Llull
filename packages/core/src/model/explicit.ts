/**
 * Explicit dynamics data (PHY-19, RS1 RS-8): the set-up recorded on `AnalysisCase.explicit` of an `explicit_dynamics` case, its recorded result
 * summary and the artifact the host stores (`FeExplicitArtifact`). Everything here is JSON-serialisable data; the solver (`llull-compute explicit`)
 * runs outside the document.
 * @invariant points (rigid walls) are in DOCUMENT units; times in seconds; velocities and gravity in the case unit system (mm/s, mm/s^2 for
 *   N-mm-t-s; m/s, m/s^2 for N-m-kg-s); element fields and histories live in the artifact store, the document keeps a bounded summary
 */

import type { Vec3 } from './vectors';
import type { NamedValue } from './topology';

export type ExplicitMassScaling =
  | { readonly mode: 'none' }
  | { readonly mode: 'selective'; readonly targetTimeStepS: number; readonly maxAddedMassRatio: number };

/**
 * Where the solver mesh comes from: the 05 mesh artifact of the case (`fea_mesh`, linear tets -> tet4) or a structured hexahedral grid llull
 * builds itself on axis-aligned boxes (`size` in document units, hex8).
 */
export type ExplicitMeshSource = { readonly kind: 'fea_mesh' } | { readonly kind: 'structured_hex'; readonly size: number };

interface ExplicitInitialVelocity {
  readonly entityId: string;
  readonly velocity: Vec3;
}

interface ExplicitRigidWall {
  readonly name: string;
  /** A point of the plane, document units. */
  readonly point: Vec3;
  /** Normal pointing into the half space the model lives in (need not be unit length; never zero). */
  readonly normal: Vec3;
}

/** D1–D5 of `ε_f = [D1 + D2 exp(D3 σ*)][1 + D4 ln ε̇*][1 + D5 T*]`, σ* = mean stress / von Mises (tension positive). */
export interface ExplicitFailure {
  readonly D: readonly [number, number, number, number, number];
  readonly source: string;
}

/** Adiabatic heating of a Johnson–Cook material (RS-8): `Ṫ = β σ:ε̇ᵖ / (ρ c_p)`, c_p from the material's PHY-01 cp model. */
export interface ExplicitHeating {
  /** Taylor–Quinney coefficient β: the fraction of plastic work turned into heat. */
  readonly taylorQuinney: NamedValue;
}

/** Where an imposed motion acts: points near box faces or nodes of a part (the 05 target subset llull_explicit resolves). */
export interface ExplicitMotionTarget {
  readonly entityId: string;
  readonly facesNear?: readonly Vec3[];
  readonly pointsNear?: readonly Vec3[];
}

/** Imposed motion of one translational dof (§3 `imposedMotions`, RS-8): a (time s, value) curve in the case units, held constant outside. */
export interface ExplicitImposedMotion {
  readonly name: string;
  readonly target: ExplicitMotionTarget;
  readonly dof: 'x' | 'y' | 'z';
  /** velocity: length/s; displacement: length, from the initial position. */
  readonly kind: 'velocity' | 'displacement';
  readonly curve: readonly (readonly [number, number])[];
}

/** Penalty contact (RS-8c): two part sets checked both ways, the nodes of `a` against the surface of `b` (one way), or `a` against itself. */
export interface ExplicitContact {
  readonly name: string;
  readonly kind: 'surface_to_surface' | 'nodes_to_surface' | 'self';
  /** Entity ids (parts of the case); the slave side of nodes_to_surface. */
  readonly a: readonly string[];
  /** Entity ids of the other side (empty for self). */
  readonly b: readonly string[];
  /** Coulomb friction: static, dynamic and the exponential decay constant (s/length) of μ(v). */
  readonly friction: { readonly static: number; readonly dynamic: number; readonly decay: number };
  /** Penalty scale f_si (LS-DYNA SLSFAC). */
  readonly penaltyScale: NamedValue;
}

/** Part quantities of a part meshed as shells only: fibre extremes and the larger principal resultants over its shells. */
export const SHELL_PART_QUANTITIES = ['von_mises_max', 'plastic_strain_max', 'membrane_resultant_max', 'bending_moment_max'] as const;

/** Per-element quantities of a shell part (kind element; element local axes): per listed shell, N11 N22 N12 / M11 M22 M12 per unit width, von Mises (skin, points, skin) and plastic strain at the thickness points. */
const ELEMENT_QUANTITIES = ['membrane_force', 'bending_moment', 'von_mises', 'plastic_strain'] as const;

/** Most shells one element history may list. */
export const MAX_HISTORY_ELEMENTS = 16;

/** Quantities a time history records, per kind (the Radioss /TH/NODE, /TH/PART and /TH/RWALL families, and per-contact series). */
export const TIME_HISTORY_QUANTITIES = {
  node: ['displacement', 'velocity', 'acceleration'],
  part: ['internal_energy', 'kinetic_energy', 'momentum', 'mass', ...SHELL_PART_QUANTITIES],
  element: ELEMENT_QUANTITIES,
  rigid_wall: ['normal_force', 'normal_impulse', 'energy'],
  contact: ['normal_force', 'normal_impulse', 'energy'],
} as const;

export type ExplicitTimeHistoryKind = keyof typeof TIME_HISTORY_QUANTITIES;

/** Requested time history (TR-EXP-10 /TH/*): nodes, a part, shells of a part, a rigid wall or a contact, written at its own interval or the case history interval. */
export interface ExplicitTimeHistory {
  readonly name: string;
  readonly kind: ExplicitTimeHistoryKind;
  /** node: the part and near points / faces (document units); part: `entityId` only; element: `entityId` and, instead of `elementIds`, `pointsNear` (the shell with the nearest centroid to each point); rigid_wall: absent. */
  readonly target?: ExplicitMotionTarget;
  /** element (alternative to `target.pointsNear`): 0-based shell indices `i + nu * j` of the part `target.entityId` (grid `[nu, nv]`, i along u, j along v, ascending from the box minimum); 1 to `MAX_HISTORY_ELEMENTS`, no repeats. */
  readonly elementIds?: readonly number[];
  /** element with `elementIds`: the shell grid `[nu, nv]` of the part when requested (a later change of the mesh refuses the job build). */
  readonly grid?: readonly [number, number];
  /** rigid_wall: id `rw-<step>.<k>` of a wall of the case. */
  readonly wallId?: string;
  /** contact: id `ct-<step>.<k>` of a contact of the case. */
  readonly contactId?: string;
  /** Subset of `TIME_HISTORY_QUANTITIES[kind]`, in request order, no repeats. */
  readonly quantities: readonly string[];
  /** Seconds; absent = the case `historyIntervalS`. */
  readonly intervalS?: number;
}

export interface ExplicitSpec {
  readonly endTimeS: number;
  readonly historyIntervalS: number;
  /** Stable step multiplier (dt = scale x min Le / c). */
  readonly timeStepScale: NamedValue;
  readonly minTimeStepS?: number;
  readonly massScaling: ExplicitMassScaling;
  /** Analysis units (mm/s^2 for N-mm-t-s). */
  readonly gravity?: Vec3;
  /** Flanagan-Belytschko viscous hourglass coefficient of the hex8 element (Q8 / Q10 decision). */
  readonly hourglassCoefficient: NamedValue;
  /** Linear and quadratic bulk viscosity coefficients (shock smearing). */
  readonly bulkViscosity: { readonly linear: NamedValue; readonly quadratic: NamedValue };
  readonly mesh: ExplicitMeshSource;
  readonly initialVelocities: Readonly<Record<string, ExplicitInitialVelocity>>;
  readonly rigidWalls: Readonly<Record<string, ExplicitRigidWall>>;
  readonly rigidWallOrder: readonly string[];
  /** Johnson–Cook failure constants per document material id (TR-EXP-21); never defaulted, always with their source (Q7). */
  readonly failure?: Readonly<Record<string, ExplicitFailure>>;
  /** Adiabatic heating per document material id (RS-8); absent = isothermal at the Johnson–Cook transition temperature. */
  readonly heating?: Readonly<Record<string, ExplicitHeating>>;
  /** Imposed motions (RS-8), by id `im-<step>.<k>`, applied in `imposedMotionOrder`. */
  readonly imposedMotions?: Readonly<Record<string, ExplicitImposedMotion>>;
  readonly imposedMotionOrder?: readonly string[];
  /** Penalty contacts (RS-8c), by id `ct-<step>.<k>`. */
  readonly contacts?: Readonly<Record<string, ExplicitContact>>;
  readonly contactOrder?: readonly string[];
  /** Requested time histories (at most 32), by id `th-<step>.<k>`. */
  readonly timeHistories?: Readonly<Record<string, ExplicitTimeHistory>>;
  readonly timeHistoryOrder?: readonly string[];
  /** Parts meshed as Belytschko–Tsay shells (thin boxes: mid-surface, thickness = the smallest dimension), by entity id (RS-8c). */
  readonly shells?: Readonly<Record<string, { readonly points: number }>>;
  /** Shell options (RS-PHY19, `set_explicit_controls`); absent = the solver default (warping on, thickness change off, rounded edges off). */
  readonly shellWarping?: boolean;
  readonly shellThicknessChange?: boolean;
  readonly shellRoundedEdges?: boolean;
  readonly results?: ExplicitResultsSummary;
}

interface ExplicitSolverInfo {
  readonly job: 'explicit';
  readonly name: 'llull-explicit';
  readonly version: string;
  readonly device: 'cpu' | 'gpu';
  readonly deterministic: boolean;
}

type ExplicitTermination = 'normal' | 'abnormal';

/** One energy sample (analysis energy unit: mJ for N-mm-t-s, J for N-m-kg-s). */
export interface ExplicitEnergyRow {
  readonly t: number;
  readonly kinetic: number;
  readonly internal: number;
  readonly hourglass: number;
  /** Kinetic energy removed by the kinematic rigid-wall constraint (stonewall energy). */
  readonly wall: number;
  /** Energy taken by contact forces (penalty springs + friction). */
  readonly contact: number;
  readonly externalWork: number;
}

export interface ExplicitWallHistory {
  readonly name: string;
  /** Sample times, s. */
  readonly t: readonly number[];
  /** Normal force the model exerts on the wall (analysis force unit), sample-averaged over the history interval. */
  readonly force: readonly number[];
}

/** One recorded time-history series (an `ExplicitTimeHistory` quantity): `components` numbers per time, analysis units. */
export interface ExplicitHistorySeries {
  /** Id `th-<step>.<k>` of the request. */
  readonly id: string;
  readonly name: string;
  readonly quantity: string;
  readonly components: number;
  readonly unit: string;
  /** Sample times, s: exact multiples of the request interval. */
  readonly t: readonly number[];
  readonly values: readonly number[];
}

/**
 * Artifact of one explicit run (JSON; stored by the host under `sha256Hex(canonicalJson(artifact))`).
 * @invariant per-element arrays have one value per element (hex8 first, then tet4); `centroids` holds 3 values per element in the FINAL
 *   configuration, analysis length units
 */
export interface FeExplicitArtifact {
  readonly kind: 'fe_explicit';
  readonly inputHash: string;
  readonly unitSystem: string;
  readonly solver: ExplicitSolverInfo;
  readonly termination: ExplicitTermination;
  readonly message: string;
  readonly cycles: number;
  readonly finalTimeS: number;
  readonly minTimeStepS: number;
  readonly initialMass: number;
  readonly addedMass: number;
  readonly elements: { readonly hex8: number; readonly tet4: number; readonly shell4: number };
  readonly energy: readonly ExplicitEnergyRow[];
  readonly walls: readonly ExplicitWallHistory[];
  readonly vonMises: readonly number[];
  readonly plasticStrain: readonly number[];
  readonly failed: readonly number[];
  /** Element temperature, K (adiabatic heating; the initial temperature without it). */
  readonly temperature: readonly number[];
  readonly centroids: readonly number[];
  /** Final / initial thickness per shell part (only from a run with `shellThicknessChange` on a model with shells). */
  readonly shellThickness?: Readonly<Record<string, ExplicitShellThickness>>;
  /** Series of the requested time histories the solver recorded (absent without a request or from a binary that does not record them). */
  readonly histories?: readonly ExplicitHistorySeries[];
}

export interface ExplicitExtreme {
  readonly value: number;
  readonly unit: string;
  /** Final-configuration element centroid, analysis length units. */
  readonly at: Vec3;
  readonly element: number;
}

/** What the run gave of one requested time history (bounded: the series live in the artifact; `explicit_time_history` reads them). */
export interface ExplicitHistorySummary {
  readonly name: string;
  readonly quantities: readonly {
    readonly quantity: string;
    readonly unit: string;
    /** `recorded`, or `EXP_TIME_HISTORY_NOT_RECORDED` when the solver output has no series for it (never read as empty data). */
    readonly status: 'recorded' | 'EXP_TIME_HISTORY_NOT_RECORDED';
    readonly samples: number;
    /** Largest absolute value over all samples and components. */
    readonly peakAbs: number;
  }[];
}

/** Thickness ratio t / t0 over the shells of one part at the end of a run with shell thickness change. */
export interface ExplicitShellThickness {
  readonly shells: number;
  readonly minRatio: number;
  readonly maxRatio: number;
}

export interface ExplicitResultsSummary {
  /** `false` = recorded WITHOUT its artifact (replay on a machine that lacks the store): state `missing`, never read as numbers. */
  readonly verified?: false;
  readonly artifactHash: string;
  readonly inputHash: string;
  readonly solver: ExplicitSolverInfo;
  readonly termination: ExplicitTermination;
  readonly cycles: number;
  readonly finalTimeS: number;
  readonly minTimeStepS: number;
  readonly elements: { readonly hex8: number; readonly tet4: number; readonly shell4: number };
  readonly energyUnit: string;
  readonly energy: {
    readonly initialKinetic: number;
    readonly finalKinetic: number;
    readonly finalInternal: number;
    readonly finalHourglass: number;
    readonly finalWall: number;
    readonly finalContact: number;
    readonly externalWork: number;
    /** (E_kin + E_int + E_hg + E_wall + E_contact - E_kin0 - W_ext) / max(E_kin0 + W_ext, tiny), TR-EXP-40, at the last sample. */
    readonly errorFinal: number;
    readonly errorMaxAbs: number;
    readonly hourglassRatioMax: number;
    /** Max |contact energy| / internal energy over the history. */
    readonly contactRatioMax: number;
    readonly addedMassRatio: number;
  };
  readonly maxVonMises: ExplicitExtreme;
  readonly maxPlasticStrain: ExplicitExtreme;
  /** Hottest element, K (RS-8 adiabatic heating). */
  readonly maxTemperature: ExplicitExtreme;
  readonly failedElements: number;
  /** Final / initial thickness per shell part (a run with `shellThicknessChange` only). */
  readonly shellThickness?: Readonly<Record<string, ExplicitShellThickness>>;
  /** Per requested time history id; absent when none was requested. */
  readonly histories?: Readonly<Record<string, ExplicitHistorySummary>>;
  readonly walls: Readonly<Record<string, { readonly peakForce: number; readonly impulse: number; readonly forceUnit: string }>>;
  readonly unverified: boolean;
  readonly unverifiedReasons: readonly string[];
  readonly reviewRequired: true;
  readonly certificationEvidence: false;
}
