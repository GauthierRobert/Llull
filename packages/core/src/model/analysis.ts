/**
 * Analysis (CAE) data: the FE set-up recorded on `CadDocument.analysis` (05 FEA hand-off, PHY-03 thermal, PHY-04 thermo-mechanical) and the
 * read-only artifact shapes + ports the host transports use. Everything here is JSON-serialisable data; solving lives outside the document.
 * @invariant lengths in a case (target points, mesh sizes, displacements) are in DOCUMENT units; loads/pressures/gravity are in the case
 *   `unitSystem`; temperatures are `Q` quantities
 */

import type { Vec3 } from './vectors';
import type { FeaTarget } from './feaTarget';
import type { DurabilityModel } from './durability';
import type { DispositionLedgerEntry } from './dispositionLedger';
import type { FitDispositions, FitLedgerEntry } from './fitDisposition';
import type { Quantity } from './quantity';
import type { Amplitude, CavityRadiation, TemperatureLimit, ThermalBcRecord, ThermalContact, ThermalStep } from './thermalBc';
import type { PrintCoupon, PrintIdealization } from './printIdealization';
import type { FeMeshAdequacy } from './meshAdequacy';
import type { SpinSweep } from './spinSweep';
import type { FeTopologyArtifact, FeTopologyMeshArtifact, TopologyStudy } from './topology';
import type { CaseDynamics, DynamicSummary, DynamicsLibrary, NodalRmsField } from './structuralDynamics';
import type { ExplicitSpec, FeExplicitArtifact } from './explicit';
import type { CaseStudies } from './convergenceStudy';
import type { ContactSettings, PretensionSettings } from './contact';
import type { AmBuildSettings } from './am';
import type { Imperfection, NonlinearResultsSummary, NonlinearThresholds } from './nonlinear';

/** Same structural id as `types.ts` `EntityId` (not imported: types.ts imports this module). */
type EntityId = string;

/** `{ value, unit }` with the 08 unit grammar (`lib/quantity`). */
export type Q = Quantity;

export type AnalysisType =
  | 'static'
  | 'modal'
  | 'buckling'
  | 'heat_steady'
  | 'heat_transient'
  | 'thermo_static'
  | 'coupled_temperature_displacement'
  | 'nonlinear_static'
  | 'creep'
  | 'frequency_response'
  | 'random_response'
  | 'explicit_dynamics'
  | 'am_build_distortion';
/** `opencourant` (PHY-19 hand-off) is typed for forward compatibility and refused (not built); `llull_explicit` is RS1 RS-8. */
export type FeSolver = 'calculix' | 'nastran' | 'opencourant' | 'llull_explicit';
export type UnitSystem = 'N-mm-t-s' | 'N-m-kg-s' | 'lbf-in-slinch-s';
export type TemperatureScale = 'degC' | 'K';
export type LoadCategory = 'limit' | 'ultimate';
export type Decision = 'accepted' | 'rejected' | 'redesign';
export type FeElementType =
  | 'C3D4'
  | 'C3D10'
  | 'CPS3'
  | 'CPS6'
  | 'CPS4'
  | 'CPS8'
  | 'CPE3'
  | 'CPE6'
  | 'CPE4'
  | 'CPE8'
  | 'S3'
  | 'S6'
  | 'S4'
  | 'S8'
  | 'B31'
  | 'B32';
/** A result probe; axisPoint / axisDirection (document units / any non-zero vector) apply to the cylindrical quantities only. */
export interface ResultProbe {
  readonly name: string;
  readonly point: Vec3;
  readonly quantity: ProbeQuantity;
  readonly axisPoint?: Vec3;
  readonly axisDirection?: Vec3;
}

export type ProbeQuantity =
  | 'temperature'
  | 'heat_flux'
  | 'u_mag'
  | 'u_x'
  | 'u_y'
  | 'u_z'
  | 'ceeq'
  | 'von_mises'
  | 's_xx'
  | 's_yy'
  | 's_zz'
  | 's_hoop'
  | 's_radial'
  | 's_axial'
  | 'u_radial'
  | 'a_x'
  | 'a_y'
  | 'a_z'
  | 'u_x_rel'
  | 'u_y_rel'
  | 'u_z_rel';

/** Constant cross-section of a beam part, document units. `rect`: `width` along the section's local 1-axis (the beam orientation), `height` along local 2. */
export type BeamSection =
  | { readonly kind: 'rect'; readonly width: number; readonly height: number }
  | { readonly kind: 'circ'; readonly diameter: number }
  | { readonly kind: 'pipe'; readonly outerDiameter: number; readonly wallThickness: number };

/**
 * How a part is meshed. solid: 3D tets; shell: shell elements on its midsurface (FEA-REST part 3, 05 §5.2); plane_stress / plane_strain: 2D elements (CPS* / CPE*) on one planar
 * face lying in z = 0; beam: a straight prismatic part meshed as a line of B31 / B32 elements along `axis` (05 §13.x). Lengths in document units.
 */
export type Idealization =
  | { readonly kind: 'solid' }
  | { readonly kind: 'plane_stress' | 'plane_strain'; readonly thickness: number; readonly sourceFacesNear: readonly Vec3[] }
  | {
      readonly kind: 'shell';
      /** Stored resolved (a number) by set_part_idealization; 'auto' (older documents) is resolved from the midsurface at mesh time. */
      readonly thickness: number | 'auto';
      /** Meshed reference surface: the midsurface, or the top / bottom surface of the wall (CalculiX OFFSET +0.5 / -0.5). */
      readonly offset: 'mid' | 'top' | 'bottom';
      /** minCoverage: paired-area fraction a face-paired midsurface needs (absent = 0.98, 05 §5.2 step 5). */
      readonly midsurface: { readonly maxThickness: number; readonly angularTolDeg: number; readonly minCoverage?: number };
      /** Composite shell: a 06 CMP laminate section (`create_laminate_sections`, sectionId) or the whole-face plies of the part replaces the part material. */
      readonly laminate?: { readonly compositePartId: string; readonly sectionId?: string };
    }
  | {
      readonly kind: 'beam';
      readonly section: BeamSection;
      /** 'geometry': the section and 1-axis are re-read from the part at mesh time (a resized or turned part follows); 'given': `section` was passed explicitly and is kept. */
      readonly sectionFrom: 'geometry' | 'given';
      /** World unit vector of the beam axis, start to end; the part's geometry (a box side, the cylinder axis) is re-read along it at mesh time. */
      readonly axis: Vec3;
      /** Unit vector of the section's local 1-axis (normal to `axis`; the local 2-axis is axis x orientation): a WORLD vector for sectionFrom 'geometry', a vector in the part's LOCAL frame for 'given' (it turns with the part). */
      readonly orientation: Vec3;
    };

/** Features removed from one analysed part before meshing (OCCT defeaturing in the mesher, STEP parts only). Lengths in document units. */
export interface DefeatureSpec {
  /** Remove cylinder / torus faces of radius <= this: fillets, rounds and small holes. */
  readonly maxFeatureSize?: number;
  /** Remove the faces nearest to these points. */
  readonly facesNear?: readonly Vec3[];
}

export interface FeaConstraint {
  readonly id: string;
  readonly name: string;
  readonly kind: 'fixed' | 'pinned' | 'symmetry' | 'displacement';
  /** displacement only; absent DOF = free. Values in document length units (0 = fixed). */
  readonly dofs?: Partial<Record<'ux' | 'uy' | 'uz' | 'rx' | 'ry' | 'rz', number>>;
  readonly target: FeaTarget;
  /** 14 FLL `set_free_body_support`: one of the three statically determinate supports of an inertial-relief case (reactions must vanish). */
  readonly freeBody?: true;
}

/**
 * Where a load of a flight export came from (14 FLL export_flight_loads): the scenario run and the instant, with the hash of the design that run
 * flew (a differing current hash makes the load stale). All null for an explicit rigid-body state.
 */
export interface FlightLoadSource {
  readonly scenario: string | null;
  readonly timeS: number | null;
  readonly designHash: string | null;
}

export interface FeaLoad {
  readonly id: string;
  readonly name: string;
  readonly loadCase: string;
  readonly category: LoadCategory;
  /**
   * `inertial` (14 FLL): the body force of a rigid-body motion, static analyses only. `vector` = absolute acceleration of the reference point O
   * (`referencePoint`, document units, default the origin) in the case unit system; `angularVelocity` / `angularAccel` in rad/s and rad/s^2 (about O,
   * model axes). The deck applies the d'Alembert body force -rho (a + alpha x r + omega x (omega x r)); `gravity` stays a separate load.
   */
  readonly kind: 'force' | 'pressure' | 'gravity' | 'moment' | 'inertial';
  readonly target?: FeaTarget;
  readonly vector?: Vec3;
  readonly magnitude?: number;
  /** force: `total` spreads the vector over the target, `per_node` applies it at each node, `per_length` (beam parts only) takes it as force per unit length along the whole part. */
  readonly distribution?: 'total' | 'per_node' | 'per_length';
  readonly referencePoint?: Vec3;
  readonly angularVelocity?: Vec3;
  readonly angularAccel?: Vec3;
  readonly flightSource?: FlightLoadSource;
}

export interface MeshControls {
  /** The mesher that meshes the case: Netgen (llull-mesh). */
  readonly mesher: 'netgen';
  readonly elementFamily: 'tet' | 'tri' | 'quad' | 'shell_quad' | 'shell_tri' | 'hex_dominant';
  readonly order: 1 | 2;
  readonly globalSize: number;
  readonly minSize?: number;
  readonly refinements: readonly { readonly target: FeaTarget; readonly size: number }[];
  readonly optimize: 'default' | 'netgen' | 'high_order' | 'none';
  /** 'conformal': touching parts are fragmented into one model and share interface nodes (STEP only). Absent = 'separate'. */
  readonly bonding?: 'conformal';
  /** 'implicit_field': implicit bodies are meshed from their field (llull-field isosurface stuffing, 14 FLL-M1), not by Netgen. Absent = the part geometry. */
  readonly source?: 'implicit_field';
}

export interface FactorSet {
  readonly ultimate: number;
  readonly yield: number;
  readonly extra: readonly { readonly name: string; readonly value: number; readonly justification: string }[];
}

export interface QualitySummary {
  readonly metrics: Readonly<Record<string, { min: number; max: number; p01: number; p99: number; outsideAcceptable: number }>>;
  readonly inverted: number;
}

export interface MeshSummary {
  /** `false` = recorded WITHOUT its artifact (replay on a machine that lacks the store): never trusted, never read as numbers (05 §4.1). */
  readonly verified?: false;
  readonly meshHash: string;
  readonly inputHash: string;
  readonly mesher: string;
  readonly mesherVersion: string;
  readonly nodes: number;
  readonly elements: Readonly<Record<string, number>>;
  readonly quality: QualitySummary;
  readonly warnings: readonly string[];
  readonly faceMap: readonly { entityId: EntityId; faceIndex: number; tag: number; residual: number }[];
}

export interface Named {
  readonly value: number;
  readonly unit: string;
  readonly source: string;
  readonly defaulted: boolean;
}

/** PHY-03 §3.1 thermal results, inside `ResultsSummary.thermal`. */
export interface ThermalResultsSummary {
  readonly temperatureScale: TemperatureScale;
  readonly times: readonly number[];
  readonly maxT: { value: number; at: Vec3; entityId: EntityId; timeS: number };
  readonly minT: { value: number; at: Vec3; entityId: EntityId; timeS: number };
  readonly maxHeatFluxW_m2: { value: number; at: Vec3; timeS: number };
  readonly bcHeatFlowsW: ReadonlyArray<{ bcId: string; timeS: number; valueW: number }>;
  readonly heatBalance: {
    inW: number;
    outW: number;
    storedW: number;
    residualRel: number;
    timeS: number;
    /** Transient only: spread of the residual between two quadratures of the BC flows over the last output interval (coarse outputs). */
    samplingRel?: number;
  };
  readonly probes: ReadonlyArray<{ probeId: string; series: ReadonlyArray<readonly [timeS: number, T: number]> }>;
  readonly propertyRangeExceeded: ReadonlyArray<{
    material: string;
    property: 'k' | 'cp' | 'density';
    validRange: [number, number];
    reached: number;
  }>;
  readonly fieldRefs: ReadonlyArray<{ resultsHash: string; step: number; timeS: number }>;
  readonly physicalConstants?: { stefanBoltzmann: Named; absoluteZero: Named };
}

/** PHY-04 M4b: per-increment results of a transient `coupled_temperature_displacement` step (times in seconds from the step start). */
export interface ThermomechTransientSummary {
  readonly temperatureScale: TemperatureScale;
  readonly series: ReadonlyArray<{
    readonly timeS: number;
    readonly maxVonMises: number;
    readonly maxDisplacement: number;
    readonly maxTemperature: number;
    readonly minTemperature: number;
  }>;
  readonly peakVonMises: { readonly value: number; readonly timeS: number; readonly at: Vec3; readonly entityId: EntityId };
  readonly peakDisplacement: { readonly value: number; readonly timeS: number; readonly at: Vec3 };
}

export interface ResultsSummary {
  /** `false` = recorded WITHOUT its artifact: state `missing`, never read as numbers (see `MeshSummary.verified`). */
  readonly verified?: false;
  readonly resultsHash: string;
  readonly inputHash: string;
  readonly solver: string;
  readonly solverVersion: string;
  readonly loadCases: readonly {
    name: string;
    category: LoadCategory;
    maxVonMises: { value: number; at: Vec3; entityId: EntityId };
    maxDisplacement: { value: number; at: Vec3 };
  }[];
  readonly frequenciesHz?: readonly number[];
  readonly bucklingFactors?: readonly number[];
  readonly units: UnitSystem;
  readonly thermal?: ThermalResultsSummary;
  /** PHY-04 M4b: present iff the case is a transient coupled_temperature_displacement case. */
  readonly thermomechTransient?: ThermomechTransientSummary;
  /** PHY-05: present iff the case is `nonlinear_static`. */
  readonly nonlinear?: NonlinearResultsSummary;
  /** PHY-11: present iff the case is `creep`. */
  readonly creep?: import('./creep').CreepResultsSummary;
  /** PHY-16: present iff the case is `am_build_distortion`: findings of the mesh and results (empty layers, probes on built nodes, large deflection). */
  readonly am?: {
    readonly findings: readonly { readonly code: string; readonly severity: 'warning' | 'error'; readonly message: string }[];
  };
  /** PHY-09: present iff the case is `frequency_response` or `random_response`. */
  readonly dynamics?: DynamicSummary;
}

/** PHY-05 §3: how the load of one `*STEP` is driven. Increments are fractions of the step time (step time = 1). */
interface IncrementControl {
  readonly initialIncrement: number;
  readonly minIncrement: number;
  readonly maxIncrement: number;
  readonly maxIncrements: number;
}

export type SolutionControl =
  | ({ readonly kind: 'load' } & IncrementControl)
  | ({
      readonly kind: 'displacement';
      readonly target: FeaTarget;
      readonly dof: 'ux' | 'uy' | 'uz';
      /** Document length units, reached at the END of the step (ramped from the previous step's value). */
      readonly value: number;
    } & IncrementControl)
  | ({
      readonly kind: 'rotation';
      readonly target: FeaTarget;
      /** A point of the rotation axis, DOCUMENT length units. */
      readonly axisPoint: Vec3;
      /** Axis direction (any non-zero length; normalised when the deck is written). */
      readonly axis: Vec3;
      /** TOTAL rigid rotation of the target about the axis, degrees (right-handed), reached at the END of the step (ramped from the previous step's value). */
      readonly angleDeg: number;
    } & IncrementControl)
  | { readonly kind: 'arc_length'; readonly initialArcLength: number; readonly maxSteps: number };

export interface AnalysisStep {
  readonly id: string;
  readonly name: string;
  /** Load-case multipliers at the END of the step; a load case not listed keeps its previous value (0 in the first step). */
  readonly multipliers: Readonly<Record<string, number>>;
  readonly amplitude: 'ramp' | 'step';
  readonly control: SolutionControl;
}

export interface CurveProbe {
  readonly id: string;
  readonly name: string;
  readonly load:
    | { readonly kind: 'load'; readonly loadId: string }
    | { readonly kind: 'reaction'; readonly constraintId: string; readonly component: 'x' | 'y' | 'z' | 'magnitude' };
  readonly displacement: { readonly point: Vec3; readonly dof: 'ux' | 'uy' | 'uz' | 'magnitude' };
}

/** Only for `custom`: keys of the ccx `*CONTROLS` FIELD line (R_n, C_n, q_0, q_u, R_p, eps, C_eps, R_l) and TIME INCREMENTATION line (I_0 ... I_T). */
export interface ConvergencePreset {
  readonly name: 'ccx_default' | 'custom';
  readonly field?: Readonly<Partial<Record<'Rn' | 'Cn' | 'q0' | 'qu' | 'Rp' | 'eps' | 'Ceps' | 'Rl', number>>>;
  readonly timeIncrementation?: Readonly<Partial<Record<'I0' | 'IR' | 'IP' | 'IC' | 'IL' | 'IG' | 'IS' | 'IA' | 'IJ' | 'IT', number>>>;
}

/** PHY-05 set-up of a `nonlinear_static` case; absent on every other case type. */
export interface NonlinearSettings {
  /** Absent until `set_nonlinear_controls` states it: the deck is refused without an explicit choice. */
  readonly nlgeom?: boolean;
  readonly convergence: ConvergencePreset;
  readonly steps: Readonly<Record<string, AnalysisStep>>;
  readonly stepOrder: readonly string[];
  /** Part -> id of the constitutive set of its material record; absent = the record's default set. */
  readonly constitutiveSets: Readonly<Record<EntityId, string>>;
  readonly probes: Readonly<Record<string, CurveProbe>>;
  readonly probeOrder: readonly string[];
  readonly outputIncrements: 'all' | 'last_per_step' | { readonly every: number };
  /** PHY-05 V1 geometric imperfections (`add_imperfection`); absent = none. */
  readonly imperfections?: Readonly<Record<string, Imperfection>>;
  readonly imperfectionOrder?: readonly string[];
  /** Limits stated by the owner or a rule for check_nonlinear (not part of the input hash); absent = none known. */
  readonly thresholds?: NonlinearThresholds;
}

/** Convergence bookkeeping of a nonlinear solve (CalculiX `.sta`): one row per increment. */
export interface FeConvergenceRow {
  readonly step: number;
  readonly increment: number;
  readonly attempts: number;
  readonly iterations: number;
  readonly totalTime: number;
}

/** PHY-03 §3.1 thermal set-up (present iff the case type is `heat_*`). */
export interface Disposition {
  readonly decision: Decision;
  readonly justification: string;
  readonly resultsHash: string;
  readonly signer: string;
  readonly signatureId: string;
  /** The signature object the signing port verified; readers re-verify it against the payload (a record without it is unverified). */
  readonly signature?: unknown;
  /** Uid of the document signed for (VIS-ID); absent or another document's: never counts. */
  readonly documentUid?: string;
}

export interface ThermalSetup {
  readonly temperatureScale: TemperatureScale;
  readonly initialTemperature?: Q;
  /** Explicit Stefan-Boltzmann constant (SI value, `defaulted: false`, with source); absent = the 2019 SI exact value. */
  readonly stefanBoltzmann?: Named;
  readonly bcs: Readonly<Record<string, ThermalBcRecord>>;
  readonly bcOrder: readonly string[];
  readonly amplitudes: Readonly<Record<string, Amplitude>>;
  readonly cavities: Readonly<Record<string, CavityRadiation>>;
  readonly contacts: Readonly<Record<string, ThermalContact>>;
  readonly step: ThermalStep;
  readonly limits: Readonly<Record<string, TemperatureLimit>>;
  readonly limitOrder: readonly string[];
  readonly dispositions: Readonly<Record<string, Disposition>>;
}

/** PHY-04 §3.1. */
export type TemperatureFieldSource =
  | {
      readonly kind: 'thermal_result';
      readonly analysisId: string;
      readonly time: number | 'last';
      readonly mapping: 'same_mesh' | 'interpolate';
    }
  | { readonly kind: 'uniform'; readonly value: Q }
  | {
      readonly kind: 'expression';
      readonly expression: string;
      readonly coordinatesUnit: 'mm' | 'm' | 'in';
      readonly temperatureUnit: 'degC' | 'K' | 'degF';
    }
  | {
      readonly kind: 'table';
      readonly csvSha256: string;
      readonly rows: number;
      readonly coordinatesUnit: string;
      readonly temperatureUnit: string;
    };

/** Stated basis of a material's `cte` model (PHY-04 §3.3 override until PHY-01 carries one). */
export type CteBasisSpec = { readonly kind: 'secant'; readonly referenceTemperature: Q } | { readonly kind: 'instantaneous' };

/** PHY-04 M4b: material axes of a part with an orthotropic CTE, in the document frame (`axis1` = material direction 1, `axis2` lies in the 1-2 plane). */
export interface MaterialOrientation {
  readonly axis1: Vec3;
  readonly axis2: Vec3;
}

export interface ThermoMechSetup {
  readonly referenceTemperature: Q;
  /** Scale the temperature field and results are reported in (recorded, never implied). */
  readonly temperatureScale: TemperatureScale;
  readonly field?: TemperatureFieldSource;
  /** Per material id: how its `cte` property model is to be read (secant at a reference, or instantaneous). */
  readonly cteBasis?: Readonly<Record<string, CteBasisSpec>>;
  readonly thermal?: ThermalSetup;
  /** Per part id: the material axes of its orthotropic CTE (absent = the document X, Y, Z axes; a rotated part then needs one). */
  readonly orientations?: Readonly<Record<EntityId, MaterialOrientation>>;
  readonly loadCaseName: string;
}

/** Carries the PHY-00 convergence `studies` / `studyOrder` of the case (see convergenceStudy.ts). */
export interface AnalysisCase extends CaseStudies<MeshControls> {
  readonly id: string;
  readonly name: string;
  readonly type: AnalysisType;
  readonly solver: FeSolver;
  readonly unitSystem: UnitSystem;
  readonly modes?: number;
  /** modal only: restrict the extracted modes to this frequency range in Hz (`*FREQUENCY` data line `modes, min, max`); absent = the lowest `modes`. */
  readonly frequencyRangeHz?: { readonly min?: number; readonly max?: number };
  /** modal only (14 FLL-D25, `set_modal_spin_sweep`): natural frequencies at each speed of a spinning structure, in the input hash; absent = the plain modal case. */
  readonly spinSweep?: SpinSweep;
  readonly factors: FactorSet;
  readonly parts: Readonly<Record<EntityId, Idealization>>;
  readonly constraints: Readonly<Record<string, FeaConstraint>>;
  readonly constraintOrder: readonly string[];
  readonly loads: Readonly<Record<string, FeaLoad>>;
  readonly loadOrder: readonly string[];
  readonly mesh: MeshControls;
  readonly meshSummary?: MeshSummary;
  readonly results?: ResultsSummary;
  readonly probes: Readonly<Record<string, ResultProbe>>;
  readonly view?: {
    readonly field: 'von_mises' | 'u_mag' | 'u_x' | 'u_y' | 'u_z' | 's_xx' | 's_yy' | 's_zz' | 'mode';
    readonly loadCase?: string;
    readonly mode?: number;
    readonly deformationScale: number;
  };
  readonly thermal?: ThermalSetup;
  readonly thermomech?: ThermoMechSetup;
  readonly nonlinear?: NonlinearSettings;
  /** PHY-06 contact pairs (nonlinear_static only); absent until the first `add_contact_pair`. */
  readonly contact?: ContactSettings;
  /** PHY-11 hold of a `creep` case; absent until `set_creep_step`. */
  readonly creep?: import('./creep').CreepStepSpec;
  /** PHY-16 additive build set-up (am_build_distortion only); absent until `am_build_setup`. */
  readonly am?: AmBuildSettings;
  /** PHY-06 bolt pretension sections (nonlinear_static only); absent until the first `add_bolt_pretension`. */
  readonly pretension?: PretensionSettings;
  /** PHY-17 topology studies of this case (plugin `topology`); absent until the first `create_topology_study`. */
  readonly topology?: Readonly<Record<string, TopologyStudy>>;
  readonly topologyOrder?: readonly string[];
  /** PHY-09 dynamic set-up: present iff the case type is frequency_response or random_response. */
  readonly dynamics?: CaseDynamics;
  /** PHY-19 explicit dynamics set-up (plugin `explicit`); absent until `set_explicit_controls`. */
  readonly explicit?: ExplicitSpec;
  /** Margin dispositions by row id (human gate). */
  readonly dispositions: Readonly<Record<string, Disposition>>;
  /** buckling only: load case applied as a `*STATIC` preload before the `*BUCKLE` step and NOT scaled (`set_buckling_preload`); absent = no preload. */
  readonly preloadLoadCase?: string;
  /** Marginal band in margin-of-safety units stated by the owner (`set_margin_band`); absent = none (no default, FR-FEA-31). */
  readonly marginalBand?: number;
  /** Per part: features removed before meshing (`defeature_for_analysis`); part of the mesh input hash. Absent = none. */
  readonly defeature?: Readonly<Record<EntityId, DefeatureSpec>>;
  /** 14 FLL-M3: per part, the printed-part (walls + infill + layer direction) idealization the deck writes as an orthotropic material (`set_print_idealization`). Absent = isotropic solid. */
  readonly printed?: Readonly<Record<EntityId, PrintIdealization>>;
}

export interface AnalysisModel {
  readonly cases: Readonly<Record<string, AnalysisCase>>;
  readonly caseOrder: readonly string[];
  readonly fitDispositions?: FitDispositions;
  /** Dispositions a human really signed (appended by dispose_fit_result), kept by the cae `replaySeed` so a recorded step re-applies its verified act. */
  readonly fitLedger?: readonly FitLedgerEntry[];
  /** Margin / thermal-limit dispositions a human really signed (appended by dispose_margin / dispose_thermal_limit), kept by the cae `replaySeed` so a recorded step re-applies its verified act. */
  readonly dispositionLedger?: readonly DispositionLedgerEntry[];
  /** Absent until the first durability command (`define_load_history`, `define_crack`; plugin `cae`, PHY-07 / PHY-08). */
  readonly durability?: DurabilityModel;
  /** PHY-09 spectrum / time-history library and equivalent-load provenance; absent until the first spectrum or history command. */
  readonly vibration?: DynamicsLibrary;
  /** 14 FLL-M3: printed coupon results (`record_print_coupon`), shared by every case; the infill exponent is fitted from them. Absent until the first. */
  readonly printCoupons?: Readonly<Record<string, PrintCoupon>>;
  readonly printCouponOrder?: readonly string[];
  readonly exceptionLedger?: readonly import('./convergenceStudy').StudyExceptionRecord[];
}

/** Mesh artifact (JSON, no typed arrays); stored by the host under `sha256Hex(canonicalJson(artifact))`. */
export interface FeMeshArtifact {
  readonly kind: 'fe_mesh';
  readonly unitSystem: UnitSystem;
  readonly mesher: string;
  readonly mesherVersion: string;
  readonly inputHash: string;
  readonly nodes: readonly (readonly [id: number, x: number, y: number, z: number])[];
  readonly blocks: readonly {
    readonly type: FeElementType;
    readonly entityId: EntityId;
    readonly elements: readonly (readonly number[])[];
  }[];
  readonly nodeSets: Readonly<Record<string, readonly number[]>>;
  readonly faceSets: Readonly<Record<string, readonly (readonly [elementId: number, face: number])[]>>;
  readonly targets: Readonly<Record<string, { readonly residual: number }>>;
  /** Parts meshed from a faceted tessellation that has curved faces (polygons, not B-rep): stresses at curved features are off by several %. */
  readonly facetedParts?: readonly EntityId[];
  /** TR-FEA-32 face map: kernel face index -> mesher surface tag with the centroid residual (analysis length unit); absent when the mesher got no kernel faces. */
  readonly faceMap?: readonly {
    readonly entityId: EntityId;
    readonly faceIndex: number;
    readonly tag: number;
    readonly residual: number;
  }[];
}

export interface FeResultsArtifact {
  readonly kind: 'fe_results';
  readonly meshHash: string;
  readonly inputHash: string;
  readonly solver: string;
  readonly solverVersion: string;
  /** Equation solver of the static steps when it was not the direct factorization: such results agree with a direct solve to about three digits (a few 1e-4 relative). */
  readonly solverMethod?: 'iterative';
  /** Threads the solver ran with, recorded only above 1: such results are reproducible to about six digits, not bit for bit. */
  readonly solverThreads?: number;
  /** Imported OP2 / FRD whose file carried no llull input-hash marker: stamped with the current hash without proof the file belongs to this set-up. */
  readonly binding?: 'imported-unbound';
  readonly steps: readonly {
    readonly step: number;
    readonly time: number;
    readonly fields: Readonly<
      Record<string, { readonly components: readonly string[]; readonly values: Readonly<Record<string, readonly number[]>> }>
    >;
  }[];
  /**
   * Spin sweep (14 FLL-D27): the MAC matrix between the mode shapes of every pair of adjacent steps (unspun first), `spinMac[p][i][j]` = MAC of mode i (solver order) at step p with
   * mode j at step p + 1, six decimals. The spun mode shapes themselves are not stored (`steps` holds the unspun modes only); absent without a sweep or when the shapes were not written.
   */
  readonly spinMac?: readonly (readonly (readonly number[])[])[];
  /** Spin sweep: number of nodes the MAC matrices were computed over (the sampled nodes of the spun steps). */
  readonly spinMacNodes?: number;
  /** Spin sweep: the byte budget the deck gave the spun mode shapes (min of the 64 MiB default and what the results cap leaves after the unspun modes), recorded with every sweep solve. */
  readonly spinMacBudgetBytes?: number;
  /** Spin sweep: per step (unspun first) the 0-based modes whose shape has no usable nodal translation (beam torsion), so their MAC is not trackable. */
  readonly spinShapeless?: readonly (readonly number[])[];
  /**
   * Spin sweep with `gyroscopic` (14 FLL-D34): per swept speed (unspun excluded) and per CORIOLIS complex mode, in the order of its `.dat` table, the sense of the mode's orbit in the rotating frame
   * about the spin axis (`s` +1 co-rotating, -1 counter-rotating, 0 no whirl: axial / torsion / standing) and its purity in [0, 1] (net orbit area rate over the total orbit amplitude product of the sampled nodes).
   */
  readonly spinWhirl?: readonly (readonly { readonly s: -1 | 0 | 1; readonly purity: number }[])[];
  /**
   * Beam section forces (05 §13.x): per result step and beam element the Gauss-weighted element MEAN of [N, V1, V2, T, M1, M2] integrated from the printed integration-point stresses at solve time
   * (the raw `.dat` tables are not stored), and the parts whose forces are unavailable with the reason. The ends follow at read time by statics (`fea_beam_forces`).
   */
  readonly beamSections?: {
    readonly steps: readonly {
      readonly step: number;
      readonly elements: readonly { readonly entityId: string; readonly element: number; readonly mean: readonly number[] }[];
    }[];
    readonly skipped: readonly { readonly entityId: string; readonly reason: string }[];
  };
  readonly dat?: {
    readonly tables: readonly { readonly title: string; readonly time: number; readonly rows: readonly (readonly number[])[] }[];
    /** Reader notes: a table whose heading was printed but whose rows could not be read (dropped, never silently). */
    readonly warnings?: readonly string[];
  };
  /** Nonlinear solves only: the increments the solver took (`.sta`). */
  readonly convergence?: readonly FeConvergenceRow[];
  /** random_response only: nodal rms field of the PHY-09 post-processing (native `llull-compute post random` or the TS reference). */
  readonly nodalRms?: NodalRmsField;
  /** Mesh adequacy measured when the solve ran (absent: imported results; readers re-measure from the mesh). */
  readonly adequacy?: FeMeshAdequacy;
}

/** Temperature table (PHY-04 TR-TMC-14): rows `[x, y, z, T]` in the units the `table` field source declares; written by `fea_import_field`. */
export interface FeTableArtifact {
  readonly kind: 'fe_table';
  readonly rows: readonly (readonly [x: number, y: number, z: number, T: number])[];
}

/** Read-only artifact store injected by the host (`ExecutionContext.feaArtifacts`). */
export interface FeArtifactPort {
  get(
    hash: string,
  ): FeMeshArtifact | FeResultsArtifact | FeTableArtifact | FeTopologyArtifact | FeTopologyMeshArtifact | FeExplicitArtifact | null;
  /**
   * The content hash (sha256 of the canonical JSON) this port verified for an artifact object it returned from `get`, null for any other
   * object. Absent = the reader hashes the artifact itself. Lets a store that already hashed the bytes spare a second mesh-sized pass.
   */
  hashOf?(artifact: object): string | null;
}

/** THE signature port (`ExecutionContext.humanSignature`; 05 FEA, 08 MAT, 09 PLM, 09 VIS). Hosts with a key store install it; none: gates refuse. A command never signs. */
export interface HumanSignaturePort {
  /** Human gate: the signer when `signature` (an Ed25519 signature object signed over the UTF-8 hex `payloadSha256`) verifies and its key is trusted, else null. */
  verify(signature: unknown, payloadSha256: string): { readonly signer: string; readonly signatureId: string } | null;
  /** Spend a verified signature (single use): false when it was already spent. Called ONLY by mutating gate paths; `verify` itself stays pure so stored dispositions can be re-checked. Absent = no single-use ledger. */
  spend?(signature: unknown, payloadSha256: string): boolean;
  /** Raw Ed25519 (RFC 8032 PureEdDSA) verification of `signatureHex` over the UTF-8 bytes of `message`; absent = this host cannot verify. */
  verifyEd25519?(publicKeyHex: string, message: string, signatureHex: string): boolean;
  /**
   * The userId of the REVOKED enrolled key record that made `signature`, when the signature is cryptographically valid over `payloadSha256` by exactly that key
   * (a key the trust store knew and later revoked). Unknown keys, test keys and bad signatures give null. It says nothing about the trust of any other key
   * and must never decide anything without a trust record behind it; used only to tell a revoked signer from a forgery. Absent = unknown.
   */
  revokedSignerOf?(signature: unknown, payloadSha256: string): string | null;
  /** Trust of a public key (64 hex chars): registered, unknown / revoked, or a published RFC 8032 test key (refused outside test mode); absent = untrusted. */
  keyTrust?(publicKeyHex: string): 'trusted' | 'untrusted' | 'test';
  /** The enrolled record of a trusted public key (the signer identity is always taken from here, never from request params). */
  signerOf?(publicKeyHex: string): { readonly keyId: string; readonly userId: string; readonly name: string } | null;
}
