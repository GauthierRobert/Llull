/**
 * Command contracts: a command is the ONE unit of change. Each is a pure function `(document, params, ctx) -> CommandResult` that returns
 * a new document; the UI, the local backend and the `llull` CLI all invoke the same set through `execute`.
 */

import type { StepOrigin } from '../model/stepOrigin';
import type { CadDocument } from '../model/types';
import type { GeometryKernel } from '../geometry/kernel';
import type { PhysicsEngine } from '../dynamics/physicsEngine';
import type { GeometryQueryEngine } from '../geometry/geometryQueries';
import type { SpatialIndexPort } from '../geometry/spatialIndex';
import type { PairCache } from '../geometry/assemblyCheck/pairCache';
import type { MeshProcessingEngine } from '../geometry/mesh/engineTypes';
import type { FieldEngine } from '../geometry/field/engineTypes';
import type { SurfaceAnalysisEngine } from '../geometry/surfaceAnalysis/types';
import type { FeArtifactPort, HumanSignaturePort } from '../model/analysis';
import type { BenchmarkReportPort } from '../model/benchmarkReport';
import type { CfdResultPort } from '../model/cfdResult';
import type { MaterialLibrary } from '../model/materialLibrary';
import type { RasterPort } from '../model/raster';
import type { PathTracePort } from '../model/pathTrace';
import type { HiddenLinePort } from '../geometry/drawingTracePort';
import type { ViewportCapturePort } from '../model/viewportCapture';
import type { MediaPort } from '../model/media';
import type { EntityPropertyReader } from '../model/entityProperties';
import type { FontProvider } from '../geometry/fontPort';
import type { PointCloudPort } from '../model/pointCloud';
import type { FlowFilePort } from '../model/flowFiles';
import type { MeshAssetPort } from '../geometry/mesh/assets';
import type { IdSource } from '../lib/id';
import type { ReplayCache } from './history/replayCache';
import type { ResolveMemo } from './resolveMemo';
import type { ZodType } from 'zod';

export interface CommandResult {
  /** The next document state. */
  document: CadDocument;
  /** Human/AI-readable summary of what happened (the agent's feedback signal). */
  summary: string;
  /**
   * Ids of entities created or affected (the caller selects/highlights them).
   * @invariant deterministic order for the same (doc-shape, params): feature-history replay zips a step's recorded `affected` with the
   *   replay's positionally to remap downstream id references.
   */
  affected: string[];
  /**
   * Structured result of read-only/query commands (e.g. `{ distance: 42, unit: 'mm' }`); absent on mutating commands. Passes through
   * `execute` and the CLI.
   */
  data?: unknown;
  /**
   * Set by `execute`/`guardCommand` only when the call was refused before or around `run` (unknown command, invalid params, kernel
   * unavailable, derivation guard, `run` threw, corrupt result). Absent on success and on a command's own graceful no-op. Surfaces map it
   * to an error.
   */
  rejected?: true;
  /** Machine-readable reason of a refusal (always set with `rejected`; a command may also set it on its own no-op). */
  error?: CommandError;
  /**
   * Params the command resolved itself and wants replayed (SC-N1: the persistent names of the edges / faces it picked), merged into the
   * FeatureStep `execute` records; never returned to the caller.
   */
  recordExtras?: Readonly<Record<string, unknown>>;
  /**
   * Which kernel answered (FR-INT-07): set by `execute` for commands annotated `requiresKernel` or `kernelOptional`, and by a plan for its
   * degraded steps. Never stored in the document.
   */
  provenance?: ResultProvenance;
}

/** Which geometry kernel produced a result, whether the exact one was asked for, and why it did not answer when it was. */
export interface ResultProvenance {
  readonly kernel: 'occt-native' | 'manifold' | 'none';
  readonly exactRequested: boolean;
  readonly fallbackReason?: string;
}

/**
 * A refusal an agent can script on (AGENT_FIRST AF-11): a stable `code` (`CMD_*` registry, `PLAN_*` build_project, pack prefixes such
 * as `KRN_*`), the offending entity ids, the offending locations (param paths such as `size.0`, or plan paths such as
 * `step 4 › iter 2 › step 1`) and a one-line fix.
 */
export interface CommandError {
  readonly code: string;
  readonly ids: readonly string[];
  readonly paths: readonly string[];
  readonly remediation: string;
  /** Machine-readable facts of the refusal (offsets, angles, cut lengths ...); absent for most codes. */
  readonly detail?: Readonly<Record<string, unknown>>;
}

/** Safety annotations; `readOnly`, `destructive` and `idempotent` are also emitted, by those names, as tool annotations (`toToolSchemas`). */
export interface CommandAnnotations {
  /** Never mutates the document: returns the SAME document, `affected: []`, results in `data`. */
  readonly readOnly?: boolean;
  /** Removes or irreversibly destroys document content (e.g. delete_entities, delete_layer). */
  readonly destructive?: boolean;
  /** Calling twice with the same params gives the same end state as once (setter semantics). */
  readonly idempotent?: boolean;
  /**
   * `execute()` appends no FeatureStep: history meta-commands (appending would recurse), `load_document` (wholesale replacement) and
   * parameter-table commands (document INPUT state, architecture L8). Not emitted in tool schemas.
   */
  readonly metaHistory?: boolean;
  /**
   * Top-level keys the schema does not declare are tolerated as descriptive metadata instead of rejected with CMD_UNKNOWN_PARAM
   * (`build_project`: plan files carry id / status / expected / notes …); a list names the only keys tolerated (keys a command records through
   * `recordExtras` that a fresh execute of the recorded params must accept, e.g. `align` `boundsFallback`). Validation strips them; `run` never sees them. Not emitted in
   * tool schemas.
   */
  readonly metadataKeys?: boolean | readonly string[];
  /**
   * Exempt from the locked-layer guard of `execute` (FR-INT-08): layer management itself (update_layer, delete_layer, set_entity_layer, which keeps its own rule), document-wide
   * replacement (load_document, clear_document) and build_project, whose nested steps are each guarded. Not emitted in tool schemas.
   */
  readonly layerManagement?: boolean;
  /**
   * Session command (OQ-MAT-09): changes the in-memory document only. `execute` appends no FeatureStep and the host neither logs nor
   * syncs it; its effect is never serialized (private material-library values, TR-MAT-31). Not emitted in tool schemas.
   */
  readonly session?: boolean;
  /**
   * Human-gated act that records its time: the host fills the declared `at` from its own clock (a caller-supplied time is never trusted) and a
   * missing `by` (`@protocol/hostParams`). Every command of the plm toolset is stamped without it. Not emitted in tool schemas.
   */
  readonly hostStamped?: boolean;
  /**
   * Needs `ExecutionContext.kernel`: `execute` no-ops it with a "kernel not ready" summary when none is available and `replayHistory`
   * refuses to regenerate a history containing it. Not emitted in tool schemas.
   */
  readonly requiresKernel?: boolean;
  /**
   * Works with or without a kernel (exact path when present, mesh path or a named refusal otherwise). `execute` stamps `CommandResult.provenance`
   * on its results; a contract test keeps this annotation and the `@invariant kernel-optional` tag in step. Not emitted in tool schemas.
   */
  readonly kernelOptional?: boolean;
  /**
   * Reads the triangles of mesh entities (measures, analyses, exports, kernel input). `execute` runs it on the full-resolution mesh of
   * every asset-backed mesh the params reach, directly or through a group, layer, component, instance or record id, or all of them when none is named (07 MSH FR-MSH-02, TECHNICAL_SPEC 13.11); when an asset cannot be read, a readOnly query that is not `writesArtifact` answers from the display mesh with a named warning (`data.lodOnly`) and every other command refuses MESH_ASSET_LOD_ONLY; MESH_ASSET_TOO_LARGE above MESH_FULL_READ_TRIANGLE_CAP refuses all. 'document' = the scope is every solid of the document whatever the params name (a drawing view without entityIds). Not emitted in tool schemas.
   */
  readonly readsMeshTriangles?: boolean | 'document';
  /** Name of the read-only query that answers what this command would do with the same params (a ghost while a form is edited); the UI reads it, nothing else does. Not emitted in tool schemas. */
  readonly previewQuery?: string;
  /** With `readsMeshTriangles`: false when, for these params on this document, the command reads no triangle (it only places what it copies), so the stored meshes are not read and an unheld asset does not matter. */
  readonly readsMeshTrianglesWhen?: (doc: CadDocument, params: unknown) => boolean;
  /** A readOnly command whose `data` is a file or a figure that leaves the document (an export): it refuses an unreadable mesh asset instead of answering from the display mesh. */
  readonly writesArtifact?: boolean;
  /** With `readsMeshTriangles: true`: true when, for these params on this document, the command's scope is the whole document (a drawing view without entityIds). */
  readonly wholeDocumentWhen?: (doc: CadDocument, params: unknown) => boolean;
}

/** A registered command: enough metadata to generate the UI affordance and the AI / CLI tool schema. */
export interface CommandDefinition<P> {
  /** Stable snake_case id, e.g. "add_box"; the CLI / AI tool name. */
  readonly name: string;
  /** One-line description shown to humans and to the AI. */
  readonly description: string;
  /** JSON-schema-like parameter spec derived from the zod params by `defineCommand`. */
  readonly paramsSchema: ParamsSchema;
  /** Runtime validator from the same zod schema; `execute` no-ops with the failing path on mismatch. */
  readonly paramsValidator?: ZodType;
  /** @invariant `ctx` is always supplied (`execute` / `runCommand`); a direct call passes one too (`defaultContext()` in tests). */
  readonly run: (doc: CadDocument, params: P, ctx: ExecutionContext) => CommandResult;
  readonly annotations?: CommandAnnotations;
}

/**
 * Maps the params of a retired command onto the call that replaced it. Persistence applies it to saved feature-history / recipe steps so
 * documents recorded before the merge still replay.
 */
export type RetiredCommandRewrite = (
  params: Record<string, unknown>,
  /** The saved top-level history step; absent for nested plan actions and recipe steps. */
  step?: { readonly id: string },
) => { readonly name: string; readonly params: Record<string, unknown> };

export interface ParamsSchema {
  type: 'object';
  properties: Record<string, ParamSpec>;
  required: string[];
}

/** The JSON-schema value kinds a parameter (or nested element) may take. */
export type ParamType = 'number' | 'integer' | 'string' | 'boolean' | 'array' | 'object';

/** Array element / nested schema: the `description` is optional. */
export interface ParamItemSpec {
  /** Absent only when `anyOf` lists the alternatives (a union of differing types). */
  type?: ParamType;
  /** JSON Schema `anyOf`: the value must match one of these branches (zod union / discriminated union). */
  anyOf?: ParamItemSpec[];
  description?: string;
  /** Constrained value set (JSON Schema `enum`). */
  enum?: readonly (string | number)[];
  /** For numbers: inclusive bounds (JSON Schema `minimum` / `maximum`); set by hand-written transport schemas, never derived from zod. */
  minimum?: number;
  maximum?: number;
  /** For `type: 'array'`: the schema of each element. */
  items?: ParamItemSpec;
  /** For `type: 'object'`: named child properties. */
  properties?: Record<string, ParamSpec>;
  /** For `type: 'object'`: child properties that must be present. */
  required?: readonly string[];
  /** For a record (`type: 'object'` keyed by any string): the schema of every value (JSON Schema `additionalProperties`). */
  additionalProperties?: ParamItemSpec;
}

/** A named parameter: an item spec that must carry a `description`. */
export interface ParamSpec extends ParamItemSpec {
  description: string;
}

/**
 * Execution context — the injected dependencies of one `execute` call (runtime: `context.ts`).
 * @invariant a command reads its kernel, id source and registry ONLY from its context (architecture L9); no command touches a module-level
 *   singleton.
 */
export type CommandLookup = (name: string) => CommandDefinition<unknown> | undefined;

/** Progress of a running `build_project`: a `start` and an `end` event per executed command. */
export interface PlanStepEvent {
  readonly phase: 'start' | 'end';
  /** 1-based ordinal of this executed command (loop iterations count one each). */
  readonly ordinal: number;
  /** Executed commands the plan expands to (an upper bound when a step fails or is skipped). */
  readonly total: number;
  readonly command: string;
  /** Index of the plan action this command belongs to. */
  readonly index: number;
  /** `end` only: whether the step succeeded. */
  readonly ok?: boolean;
  /** `end` only: position of the step's report in `data.steps`. */
  readonly stepPosition?: number;
}

/**
 * Read-only access to material library files held on this machine (08 MAT M3, `~/.llull/libraries/` on the server). Private-library
 * values reach a document only through this port; absent / null = none installed.
 */
export interface MaterialLibraryProvider {
  /** The library `libraryId` at `version`, or null when this machine does not hold it (or the file is not a valid library). */
  get(libraryId: string, version: string): MaterialLibrary | null;
}

/**
 * Content-addressed objects of this machine's local vault (09 PLM M3): an object is the exact text whose SHA-256 names it. Absent / null = no vault, and
 * a frozen revision whose snapshot was externalized cannot be read (the commands that need it refuse with PLM_VAULT_OBJECT_MISSING).
 */
export interface ObjectStorePort {
  has(sha256: string): boolean;
  /** The object's text, re-hashed by the store: null when absent or damaged. */
  get(sha256: string): string | null;
}

/** A file the host opens for an export too large to come back as one string (3MF above ~8 million triangles; 05 IMP 14.12). */
export interface ExportFileWriter {
  write(chunk: Uint8Array): void;
  /** Rewrites bytes already written (the ZIP local header whose sizes were not known yet). */
  patch(offset: number, bytes: Uint8Array): void;
  /** Completes the file; `path` is where it is on the host. */
  close(): { readonly path: string };
  /** Discards a partial file. */
  abort(): void;
}

export interface ExportFilePort {
  /** Opens a new file named after `fileName` (the host picks the folder and keeps the name unique); null when none can be opened. */
  open(fileName: string): ExportFileWriter | null;
}

/** Run state of one `execute` call (host state, never document state): the worst degraded provenance its nested executes reported. */
export interface ProvenanceScope {
  degraded: ResultProvenance | null;
}

export interface ExecutionContext {
  /** Set by `execute`: where the executes this call makes (nested) report a degraded kernel, so an unannotated composing command still carries it. */
  readonly provenanceScope?: ProvenanceScope;
  /** Who runs the command and when (host-provided): recorded on the steps it makes; absent = not recorded. */
  readonly origin?: StepOrigin;
  /** Set by `runCommand` while a command runs: a command it executes in turn is nested (a query then refuses an unreadable mesh asset instead of degrading). */
  readonly nested?: boolean;
  /** Set by `runCommand`: the command about to run is itself checked by the locked-layer guard, so the executes it makes are judged by its guard on the final result. */
  readonly judgesNestedLocks?: boolean;
  /** Set by `runCommand`: this call is nested in a command that judges locked layers on its final result, so its own guard defers to it (layerLock.ts). */
  readonly lockJudgedByCaller?: boolean;
  /** Geometry kernel for booleans/fillets; null while none is installed or loaded. */
  readonly kernel: GeometryKernel | null;
  /** Rigid-body physics engine for `simulate_motion`; null/absent while none is installed. */
  readonly physics?: PhysicsEngine | null;
  /** Independent reference engine for the motion cross-check (`check_motion_truth` engines ["reference"], DRV-V1); null/absent while none is installed. */
  readonly physicsReference?: PhysicsEngine | null;
  /** Batch mesh-query engine (distance / ray / occlusion, TR-FPR-19); null/absent = the default `meshBvh` engine. */
  readonly geometryQueries?: GeometryQueryEngine | null;
  /** Instance-BVH builder (plant 09 VIS-M8e; `render_stats`, `check_clashes` broad phase); null/absent = the TypeScript build. */
  readonly spatialIndex?: SpatialIndexPort | null;
  /** Pair-result cache of `check_assembly` (08 ASC TR-ASC-10), owned by the host so it survives across runs; null/absent = a resolveMemo, else the run's own reuse only. */
  readonly pairCache?: PairCache | null;
  /** Extra mesh-processing engine (Manifold, native; 07 MSH TR-MSH-02); null/absent = the built-in TypeScript engine alone (ops it lacks refuse with MESH_ENGINE_UNSUPPORTED). */
  readonly meshProcessing?: MeshProcessingEngine | null;
  /** Implicit-field engine (tape evaluation, interval-pruned meshing, measures; 05 IMP TR-IMP-02); null/absent = the built-in TypeScript engine. */
  readonly fieldEngine?: FieldEngine | null;
  /** Surface-analysis engine (curvature / continuity / deviation / draft, 02 SRF M4); null/absent = the default TS NURBS engine. */
  readonly surfaceAnalysis?: SurfaceAnalysisEngine | null;
  /** Read-only FE mesh/results artifact store (host-provided); null/absent = `record_fe_*` commands no-op with FEA_ARTIFACT_NOT_FOUND. */
  readonly feaArtifacts?: FeArtifactPort | null;
  /** Read-only CFD result store (host-provided, 12 CFD); null/absent = `record_cfd_results` refuses with CFD_RESULT_MISSING. */
  readonly cfdResults?: CfdResultPort | null;
  /** Latest benchmark report of the solver in use (host-provided, PHY-00 FR-VNV-09); null/absent = `check_verification` reports no benchmark item. */
  readonly benchmarks?: BenchmarkReportPort | null;
  /** The signature port (verification of human signatures, Ed25519; 05/08/09); null/absent = human-gate commands refuse. */
  readonly humanSignature?: HumanSignaturePort | null;
  /** The local vault's content-addressed objects (externalized release snapshots); null/absent = no vault. */
  readonly objects?: ObjectStorePort | null;
  /** Material library files of this machine (`import_material_library` by reference, `resolve_material_libraries`); null/absent = none. */
  readonly libraries?: MaterialLibraryProvider | null;
  /** Native offscreen raster (`renderer: 'native'`, plant 09 VIS-M9 / RS-5); null/absent = NATIVE_TOOL_MISSING. */
  readonly raster?: RasterPort | null;
  /** Native path tracer (`render_realistic`, RV1 RV-M3); null/absent = NATIVE_TOOL_MISSING. */
  readonly pathTrace?: PathTracePort | null;
  /** Native hidden-line tracer of drawing views (S3P-M7, `llull-compute hlr`); null/absent = the drawings plugin traces in TypeScript (same lines, slower). */
  readonly hiddenLines?: HiddenLinePort | null;
  /** The open desktop viewport (`capture_viewport`, ASC M6a); null/absent = VIEWPORT_UNAVAILABLE. */
  readonly viewportCapture?: ViewportCapturePort | null;
  /** Native video encoder (`render_animation` format gif / mp4, PHY-22 MOV-M2); null/absent = NATIVE_TOOL_MISSING (use apng). */
  readonly media?: MediaPort | null;
  /** Property bag of an entity through the installed plugins' providers (plant 09 VIS $3.4); absent = core keys only. */
  readonly properties?: EntityPropertyReader;
  /** Fonts the host bundles (03 WRP, Fira Sans); null/absent = outline text needs `import_font`. */
  readonly fonts?: FontProvider | null;
  /** Point-cloud assets of this machine (plant 10, TR-SCN-02); null/absent = scan queries refuse with SCN_ASSET_UNAVAILABLE. */
  readonly pointClouds?: PointCloudPort | null;
  /** Stored flow result files (slice / streamlines, 12 CFD; `render_view` overlay `cfd`); null/absent = that overlay draws nothing and says so. */
  readonly flowFiles?: FlowFilePort | null;
  /** Content-addressed mesh asset store of this machine (07 MSH FR-MSH-02); null/absent = big meshes refuse with MESH_ASSET_UNAVAILABLE. */
  readonly meshAssets?: MeshAssetPort | null;
  /** Content-addressed image asset store of this machine (RV1 RV-M1 textures); null/absent = `import_texture fileKey` refuses with TEXTURE_ASSET_UNAVAILABLE. */
  readonly imageAssets?: import('../geometry/imageAssets').ImageAssetPort | null;
  /** Time-series store of this machine (digital-twin data, RV1 RV-M7); null/absent = data commands refuse with TWIN_STORE_UNAVAILABLE. */
  readonly timeSeries?: import('../geometry/timeSeries').TimeSeriesPort | null;
  /** Native glTF geometry decoder (Draco, meshopt; RV1 RV-M6); null/absent = a compressed glTF refuses with GLTF_DECODER_MISSING. */
  readonly meshCodec?: import('../geometry/meshCodec').MeshCodecPort | null;
  /** Native mesh tile builder (streamed LOD of a large linked document, RV1 RV-M5); null/absent = links stay untiled. */
  readonly meshTiles?: import('../geometry/meshTiles').MeshTilePort | null;
  /** Files of this host for exports too large to return as a string (`export_3mf` toFile); null/absent = such exports stay in memory and refuse above their ceiling. */
  readonly exportFiles?: ExportFilePort | null;
  /** The llull version of the host running the command (the server / CLI package version), stamped into export provenance; null/absent = not a llull host (exports write null). */
  readonly hostVersion?: string | null;
  /** Mints every id the command creates. */
  readonly ids: IdSource;
  /** Resolves command names for commands that run other commands. */
  readonly registry: CommandLookup;
  /** Nesting depth of `build_project` plans (re-entrancy guard). */
  readonly projectDepth: number;
  /** Nesting depth of `instantiate_recipe` expansions (re-entrancy guard). */
  readonly recipeDepth: number;
  /**
   * Key of the feature-history step currently running, if any. A nested `execute` inside a step belongs to that step: it mints from the
   * same id source and appends no step of its own.
   */
  readonly stepKey?: string;
  /**
   * Set ONLY by the history replay machinery (`runReplayStep`) while it re-runs a recorded step: a recorded human confirmation `{ verified: true }` is honoured
   * only then. Never derived from params, so a direct or agent call cannot set it.
   */
  readonly replaying?: true;
  /** Replay prefix cache; null disables it. Results depend on the kernel, so the default context keeps one cache per installed kernel. */
  readonly replayCache: ReplayCache | null;
  /** Memo shared by the runs of one host resolve (TECHNICAL_SPEC 13.9: plan steps and a command's mesh preparation); null/absent = nothing is shared. */
  readonly resolveMemo?: ResolveMemo | null;
  /**
   * Observer of `build_project` execution (CLI progress, timeouts); a throw aborts the plan. Optional and side-effect only: it never
   * changes a result.
   */
  readonly onStep?: (event: PlanStepEvent) => void;
}
