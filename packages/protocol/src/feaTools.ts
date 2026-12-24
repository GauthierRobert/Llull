/**
 * FE pipeline tools (host tools, `defineHostTool` like the exchange tools): meshing (Netgen) and solving (CalculiX) run on
 * the host behind the injected `FeaToolsPort` (server/); every document change still goes through registry commands
 * (`record_fe_mesh` / `record_fea_results`) via the injected `applyCommand`.
 *   fea_mesh    analysed solids -> tet mesh artifact -> record_fe_mesh
 *   fea_solve   mesh artifact -> input deck -> CalculiX -> results artifact -> record_fea_results
 *   fea_export  the solver deck or a VTU of the mesh (+ results): CalculiX .inp (default), Nastran .bdf or .vtu; text + sha256, nothing run
 *   fea_import_results  an external CalculiX .frd or Nastran .op2 of the current mesh -> results artifact -> record_fea_results
 *   fea_stop          kills the running mesh / solve of a case in this host; nothing is recorded
 *   fea_import_field  a CSV `x,y,z,T` -> table artifact -> set_temperature_field (PHY-04 TR-TMC-14)
 *   run_convergence_study  fea_mesh + fea_solve of one analysis at 3 to 6 mesh sizes -> record_convergence_study (PHY-00 VNV-M3)
 *   am_calibrate_inherent_strain  set_inherent_strain trial -> fea_solve -> process_report probe, looped on a private copy of the document until
 *     am_calibration_step reports the fitted strain; nothing is stored (PHY-16 PRC-b)
 */
import { base64ToUint8Array } from '@lib/base64';
import { errorMessage } from '@lib/errorMessage';
import type { CadDocument } from '@core/model/types';
import { getCommand } from '@core/commands/registry';
import { z } from '@core/commands/schema';
import type { ParamsSchema } from '@core/commands/types';
import type { ToolDefinition } from './tools';
import { defineHostTool, type HostTool } from './hostTool';
import type { CommandOutcome } from './restProtocol';

export type FeaToolResult = Omit<CommandOutcome, 'changed'>;

/** The host document and the command bus the transports record their results through. */
export interface FeaHost {
  readonly getDoc: () => CadDocument;
  readonly applyCommand: (name: string, params: unknown) => FeaToolResult;
  /** The caller's cancellation (CLI Ctrl-C, a closed REST request): a native job stops waiting on it and commits nothing. */
  readonly signal?: AbortSignal;
  /** One line per progress report of a native job (the CLI's `--progress`). */
  readonly onProgress?: (line: string) => void;
  /** Structured progress of a multi-phase run (a convergence study's levels): the backend publishes each as a `/live` `progress` event. */
  readonly onJobEvent?: (event: FeaJobEvent) => void;
}

/** One report of a multi-phase FE run: what it works on, where it is (`step` of `total`) and finite named readouts. */
interface FeaJobEvent {
  readonly op: string;
  readonly subject: string;
  readonly stage: string;
  readonly message: string;
  readonly step: number;
  readonly total: number;
  readonly values: Readonly<Record<string, number>>;
}

/** A temperature table as the agent gave it: CSV text and the units it declares. */
export interface FieldTableInput {
  readonly csv: string;
  readonly coordinatesUnit: string;
  readonly temperatureUnit: string;
}

/** Deck / export formats of `fea_export`. */
const FEA_EXPORT_FORMATS = ['calculix_inp', 'nastran_bdf', 'vtu'] as const;
export type FeaExportFormat = (typeof FEA_EXPORT_FORMATS)[number];

/** Result file formats of `fea_import_results`. */
const FEA_RESULT_FORMATS = ['frd', 'op2'] as const;
type FeaResultFormat = (typeof FEA_RESULT_FORMATS)[number];

/** An external results file as the agent gave it (already decoded to bytes). */
export interface ResultsFileInput {
  readonly format: FeaResultFormat;
  readonly bytes: Uint8Array;
}

/** Parameters of `run_convergence_study`: the flat quantity object is validated by the host (@cae `planStudy`). */
export interface ConvergenceStudyOptions {
  readonly quantity: Readonly<Record<string, unknown>>;
  /** 'h' mesh size (default), 'dt' transient time step, 'p' element order; validated by the host. */
  readonly refinement?: string;
  readonly levels?: number;
  readonly ratio?: number;
  readonly finest?: number;
  readonly formalOrder?: number;
  readonly safetyFactor?: number;
  readonly timeoutS?: number;
}

/** Options of one fea_solve run. */
export interface FeaSolveOptions {
  readonly timeoutS?: number;
  /** Solver threads (1 = bit-reproducible results; more = faster, last digits vary between runs). Absent: the host default (LLULL_FEA_THREADS, else 1). */
  readonly threads?: number;
  /** Equation solver of the static steps: 'direct' (default) or 'iterative' (faster on bulky solid models, results to about three digits). */
  readonly solver?: FeaSolverMethod;
}

const FEA_SOLVER_METHODS = ['direct', 'iterative'] as const;
type FeaSolverMethod = (typeof FEA_SOLVER_METHODS)[number];

/** Port to the FE transports (implemented in `server/`). Failures are results (`isError`, summary starts `<tool> <CODE>`), not throws. */
export interface FeaToolsPort {
  mesh(analysisId: string, host: FeaHost): Promise<FeaToolResult>;
  solve(analysisId: string, options: FeaSolveOptions, host: FeaHost): Promise<FeaToolResult>;
  /** Ends the running mesh / solve / study of a case in this host; FEA_NOT_RUNNING when there is none. */
  stop(analysisId: string): Promise<FeaToolResult>;
  exportDeck(
    analysisId: string,
    host: FeaHost,
    options?: { readonly format?: FeaExportFormat; readonly encoding?: 'ascii' | 'base64' },
  ): Promise<FeaToolResult>;
  importResults(analysisId: string, file: ResultsFileInput, host: FeaHost): Promise<FeaToolResult>;
  importField(analysisId: string, table: FieldTableInput, host: FeaHost): Promise<FeaToolResult>;
  convergenceStudy(analysisId: string, options: ConvergenceStudyOptions, host: FeaHost): Promise<FeaToolResult>;
  calibrateInherentStrain(analysisId: string, options: AmCalibrationOptions, host: FeaHost): Promise<FeaToolResult>;
}

/** Options of `am_calibrate_inherent_strain`: the `am_calibration_step` params but analysisId and trials (the plugin command validates them), and the solver limit. */
export interface AmCalibrationOptions {
  readonly params: Readonly<Record<string, unknown>>;
  readonly timeoutS?: number;
}

/** Bounds of the solver wall-clock limit (seconds): schema `minimum` / `maximum`, enforced again by the transport. */
export const FEA_SOLVE_TIMEOUT_S = { min: 1, max: 86400 } as const;
/** Bounds of the solver thread count: schema `minimum` / `maximum`, clamped again by the transport. */
export const FEA_SOLVE_THREADS = { min: 1, max: 256 } as const;

const ANALYSIS_ID_TEXT = 'Id of the analysis case (create_analysis).';
const analysisId = (description = ANALYSIS_ID_TEXT): z.ZodString => z.string().min(1).describe(description);
const timeoutRange = { minimum: FEA_SOLVE_TIMEOUT_S.min, maximum: FEA_SOLVE_TIMEOUT_S.max } as const;

const feaMeshTool = defineHostTool({
  name: 'fea_mesh',
  description:
    'Mesh the solid parts of a finite-element analysis (Netgen tetrahedra, set_mesh_controls): the parts are exported from the geometry ' +
    'kernel (exact STEP with the OCC kernel, else a faceted STL), the constraint / load / refinement points are resolved to the ' +
    'nearest faces and nodes, and the mesh is stored as a content-addressed artifact and recorded with record_fe_mesh. ' +
    'Run it after the set-up commands and before fea_solve; any set-up change makes the mesh stale. Needs the llull-mesh sidecar (Netgen) on the server. ' +
    'With set_mesh_controls source implicit_field, implicit bodies are instead meshed straight from their field by llull-compute (isosurface ' +
    'stuffing, no Netgen): data.fieldParts gives each body its element count, volume and dihedral-angle range; refused with FLL_IMPLICIT_MESH_QUALITY, ' +
    'FLL_IMPLICIT_MESH_TOO_LARGE or FLL_IMPLICIT_FIELD_MISSING (a part that is not an implicit body).',
  params: z.object({ analysisId: analysisId() }),
  annotations: { idempotent: true },
});

const feaSolveTool = defineHostTool({
  name: 'fea_solve',
  description:
    'Solve a meshed analysis with CalculiX (ccx): writes the input deck from the document, runs the solver, reads the results into ' +
    'a content-addressed artifact and records their summary with record_fea_results (then use analysis_report / check_analysis). ' +
    'A modal analysis returns the natural frequencies (eigenfrequencies, Hz) and mode shapes: read them with analysis_report (eigen) and fea_result_field (mode). ' +
    'Refuses a missing or stale mesh (run fea_mesh). Needs ccx on the server (LLULL_CCX).',
  params: z.object({
    analysisId: analysisId(),
    timeoutS: z
      .number()
      .optional()
      .describe(
        `Solver wall-clock limit in seconds, ${FEA_SOLVE_TIMEOUT_S.min} to ${FEA_SOLVE_TIMEOUT_S.max} (default 600); values outside are clamped.`,
      ),
    threads: z
      .number()
      .int()
      .optional()
      .describe(
        'Solver threads (default 1, or LLULL_FEA_THREADS on the host). 1 gives bit-reproducible results. More threads shorten a large solve ' +
          '(about half the time at 4) but the last digits of the results then vary from run to run (relative difference around 1e-6); the ' +
          'summary, data.threads and the results artifact (solverThreads) record the count.',
      ),
    solver: z
      .enum(FEA_SOLVER_METHODS)
      .optional()
      .describe(
        'Equation solver of a linear static case. "direct" (default): sparse factorization, the reference. "iterative": preconditioned ' +
          'conjugate gradients, about 2.5 times faster on one thread for bulky solid models (47k quadratic tetrahedra: 46 s instead of 117 s) ' +
          'and reproducible run to run, but its results agree with the direct solve only to about three digits (stress within a few 1e-4 relative); ' +
          'solid parts only, no contact or pretension (else FEA_SOLVER_OPTION_UNSUPPORTED). The results artifact records solverMethod.',
      ),
  }),
  ranges: { timeoutS: timeoutRange, threads: { minimum: FEA_SOLVE_THREADS.min, maximum: FEA_SOLVE_THREADS.max } },
  annotations: { idempotent: true },
});

const feaStopTool = defineHostTool({
  name: 'fea_stop',
  description:
    'Stop the running fea_mesh or fea_solve of an analysis in this host (the desktop backend for --app, or this CLI process), also a ' +
    'run_convergence_study or am_calibrate_inherent_strain of it: the mesher or solver process tree is killed and NOTHING is recorded. The ' +
    'interrupted call answers FEA_MESH_CANCELLED, FEA_SOLVE_CANCELLED, FEA_STUDY_CANCELLED or PRC_CALIBRATION_CANCELLED. Errors: FEA_NOT_RUNNING ' +
    '(nothing of the analysis runs here; data.running lists what does).',
  params: z.object({ analysisId: analysisId('Id of the analysis case whose running mesh or solve is stopped.') }),
  annotations: {},
});

const feaExportTool = defineHostTool({
  name: 'fea_export',
  description:
    'Export a meshed analysis without running a solver: format calculix_inp (default, the CalculiX .inp deck), nastran_bdf (Nastran bulk data, ' +
    'SOL 101 / 103 / 105 for static / modal / buckling; small-field format; moments as MOMENT on an RBE3 reference grid) or vtu (VTK XML ' +
    'UnstructuredGrid of the mesh and, when current results are recorded, displacement / stress arrays for ParaView). Returns data.text, ' +
    'data.sha256, data.fileName and data.format; with the llull CLI use --save <path> to write it. Refuses a missing or stale mesh.',
  params: z.object({
    analysisId: analysisId(),
    format: z.enum(FEA_EXPORT_FORMATS).optional().describe('calculix_inp (default) | nastran_bdf | vtu.'),
    encoding: z.enum(['ascii', 'base64']).optional().describe('vtu only: array encoding, ascii (default) or inline base64 binary.'),
  }),
  annotations: { readOnly: true },
});

const feaImportResultsTool = defineHostTool({
  name: 'fea_import_results',
  description:
    'Import the results of an external solver run for the CURRENT mesh: format frd (CalculiX) or op2 (Nastran, single-precision, CTETRA stress ' +
    'and displacement / eigenvalue tables; run the BDF of fea_export format nastran_bdf so the grid ids are the mesh ids). The file must belong to ' +
    'the current mesh (every mesh node has a result), else FEA_RESULTS_MESH_MISMATCH / FEA_OP2_MESH_MISMATCH: a foreign mesh is not imported. The ' +
    'results are stored as a content-addressed artifact and recorded with record_fea_results (the same trust path as fea_solve), so analysis_report, ' +
    'compute_margins and check_analysis read them. Give the file inline (dataBase64) or as a file in the server exchange directory (path); the ' +
    'llull CLI reads a local file with file=<path>. The OP2 layout is that of pyNastran and is NOT verified against a real MSC / NX file.',
  params: z.object({
    analysisId: analysisId(),
    format: z.enum(FEA_RESULT_FORMATS).describe('frd (CalculiX) or op2 (Nastran).'),
    dataBase64: z.string().optional().describe('The file content, base64 (alternative to path).'),
    path: z.string().min(1).optional().describe('The file inside the server exchange directory (alternative to dataBase64).'),
  }),
  annotations: { idempotent: true },
});

const feaImportFieldTool = defineHostTool({
  name: 'fea_import_field',
  description:
    'Import a temperature table for a thermo_static analysis: CSV lines "x,y,z,T" (optional header x,y,z,T; # comments) with the ' +
    'units you DECLARE (coordinatesUnit mm | m | in ...; temperatureUnit degC | K | degF). The table is stored as a content-addressed ' +
    'artifact and the analysis field is set to it (set_temperature_field kind table). At deck time every mesh node must have a row ' +
    'within 1e-6 of the model size, else the solve is refused with TMC_FIELD_TABLE_UNMATCHED (nearest-node match, no interpolation). ' +
    'Give the CSV inline (csv) or as a file in the server exchange directory (path); the llull CLI reads a local file with file=<path>. ' +
    'Run it after fea_mesh when the rows should follow the mesh nodes (the node coordinates are in the mesh artifact). Next: check_thermo_mechanical.',
  params: z.object({
    analysisId: analysisId('Id of a thermo_static analysis (create_analysis).'),
    csv: z.string().optional().describe('CSV text, one "x,y,z,T" row per line.'),
    path: z.string().min(1).optional().describe('CSV file inside the server exchange directory (alternative to csv).'),
    coordinatesUnit: z.string().min(1).describe('Length unit of the x, y, z columns, e.g. "mm". Required, no default.'),
    temperatureUnit: z.enum(['degC', 'K', 'degF']).describe('Unit of the T column. Required, no default.'),
  }),
  annotations: { idempotent: true },
});

const convergenceStudyTool = defineHostTool({
  name: 'run_convergence_study',
  description:
    'Convergence (solution verification) study of ONE result of a finite-element analysis: re-meshes and re-solves the analysis at 3 to 6 ' +
    'levels of ONE refinement kind: refinement h (default) mesh sizes (finest globalSize x ratio^k), dt the transient time step of a heat_transient analysis ' +
    '(fixed increments, finest in seconds, every increment must divide the end time), p the element order (2 levels: order 2 then 1, an indicator only, no observed order); ' +
    'kinds are never mixed. The analysis own mesh controls and step are NOT changed. Reads the quantity at every level, and records the ' +
    'study with record_convergence_study (which re-derives every number from the stored artifacts). Then run check_verification: observed order, ' +
    'Richardson value and the Grid Convergence Index (a fraction: 0.01 = 1 %). The quantity is { kind: probe, probeId, loadCase? } | { kind: field_max, ' +
    'field: von_mises | u_mag, loadCase } | { kind: frequency, mode } | { kind: buckling_factor, mode }; prefer a probe away from singular spots ' +
    '(point loads, sharp corners): a maximum there does not converge. Solid (tetrahedral) analyses; every level costs a mesh and a solve. A level ' +
    'that fails to mesh or solve stops the study (VNV_LEVEL_FAILED with the 05 code); a level above 2 million elements is VNV_LEVEL_TOO_LARGE. ' +
    'Needs the llull-mesh sidecar (Netgen) and ccx on the server.',
  params: z.object({
    analysisId: analysisId(),
    // a flat object the host validates (@cae planStudy)
    quantity: z
      .record(z.string(), z.unknown())
      .describe(
        'The result to follow: kind probe | field_max | frequency | buckling_factor, with probeId / loadCase / field / mode as the kind needs.',
      ),
    refinement: z
      .enum(['h', 'dt', 'p'])
      .optional()
      .describe(
        "What the levels refine: 'h' mesh size (default), 'dt' transient time step (heat_transient), 'p' element order (2 levels).",
      ),
    levels: z.number().int().optional().describe('Number of levels: 3 to 6 for h and dt (default 3), 2 for p.'),
    ratio: z.number().optional().describe('Size ratio between consecutive levels, > 1.1, recommended >= 1.3 (default 2, an llull choice).'),
    finest: z
      .number()
      .optional()
      .describe(
        'Size of the finest level: globalSize in document units for h (default the analysis own), the increment in seconds for dt (default endTime / (8 x ratio^(levels-1))); ignored by p.',
      ),
    formalOrder: z
      .number()
      .optional()
      .describe('Formal order of the method for the quantity (default: the textbook table of the element order, named).'),
    safetyFactor: z.number().optional().describe('GCI safety factor Fs (default 1.25, named).'),
    timeoutS: z
      .number()
      .optional()
      .describe(
        `Solver wall-clock limit per level in seconds (default 600); values outside ${FEA_SOLVE_TIMEOUT_S.min} to ${FEA_SOLVE_TIMEOUT_S.max} are clamped.`,
      ),
  }),
  // levels: the host refuses outside 2..6 itself (with the refinement's own rule)
  ranges: { levels: { minimum: 2, maximum: 6 }, timeoutS: timeoutRange },
  annotations: { idempotent: true },
});

/** The `am_calibration_step` params without the loop state (`trials`), beside the tool's own: read from the registry, never a copy. */
function calibrationSchema(own: ParamsSchema): ParamsSchema {
  const step = getCommand('am_calibration_step')?.paramsSchema;
  if (step === undefined)
    throw new Error('am_calibrate_inherent_strain: am_calibration_step is not registered (install the cae plugin first)');
  const properties = Object.fromEntries(Object.entries(step.properties).filter(([key]) => key !== 'trials'));
  const required = [...new Set([...step.required.filter((key) => key !== 'trials'), ...own.required])];
  return { ...step, properties: { ...properties, ...own.properties }, required };
}

const amCalibrateTool = defineHostTool({
  name: 'am_calibrate_inherent_strain',
  description:
    'Calibrate the inherent strain of an additive-build coupon (am_build_distortion, PHY-16 §5.3) against ONE measured distortion: loops, in a private copy of the document, ' +
    'set_inherent_strain with a trial strain scale s (epsilon* = s x ratios) -> fea_solve -> the probe reading of process_report -> the next scale of am_calibration_step ' +
    '(secant: distortion is linear in the strain, so 2 to 3 solves; at most 6), until the reading matches the measured value within tolerance. The case must already be ' +
    'meshed (fea_mesh) and carry the probe (add_result_probe), the build set-up and release steps. Returns the fitted strain, the residual, the iterations and the history with ' +
    'unverified / reviewRequired, and data.store: the set_inherent_strain call (calibrated true, source = the measurement) to make yourself; NOTHING is stored in the document. ' +
    "fit 'scalar' only: 'orthotropic_xy' has two unknowns and is refused (PRC_CALIBRATION_UNDERDETERMINED; give ratios instead). Refused: root outside the bounds " +
    '(PRC_CALIBRATION_OUT_OF_BOUNDS), a probe that does not respond (PRC_CALIBRATION_NO_SENSITIVITY), no convergence (PRC_CALIBRATION_NOT_CONVERGED), a failed solve (its 05 code). Needs ccx on the server.',
  params: z.object({
    analysisId: analysisId(),
    timeoutS: z
      .number()
      .optional()
      .describe(
        `Solver wall-clock limit PER SOLVE in seconds (default 600); the loop runs up to 6 solves; values outside ${FEA_SOLVE_TIMEOUT_S.min} to ${FEA_SOLVE_TIMEOUT_S.max} are clamped.`,
      ),
  }),
  ranges: { timeoutS: timeoutRange },
  extendSchema: calibrationSchema,
  annotations: { idempotent: true, readOnly: true },
});

const FEA_TOOLS = [
  feaMeshTool,
  feaSolveTool,
  feaStopTool,
  feaExportTool,
  feaImportResultsTool,
  feaImportFieldTool,
  convergenceStudyTool,
  amCalibrateTool,
] as const;

export function buildFeaToolDefinitions(): ToolDefinition[] {
  return FEA_TOOLS.map((tool) => tool.definition());
}

type ParamsOf<T> = T extends HostTool<infer P> ? P : never;

const failure = (message: string): FeaToolResult => ({ summary: message, affected: [], isError: true });

/** What `applyFeaToolCall` needs: the port (null = not configured) + the host. */
interface FeaDeps extends FeaHost {
  readonly fea?: FeaToolsPort | null;
  /** Exchange-directory reader for `path` (the same port the STEP / code imports use). */
  readonly files?: { readonly readExchangeFile: (path: string, encoding: 'base64' | 'utf8') => Promise<string> } | null;
}

/** A timeoutS clamped into FEA_SOLVE_TIMEOUT_S; nothing when absent or not positive (the host default). */
function clampedTimeout(requested: number | undefined): { readonly timeoutS?: number } {
  if (requested === undefined || requested <= 0) return {};
  return { timeoutS: Math.min(FEA_SOLVE_TIMEOUT_S.max, Math.max(FEA_SOLVE_TIMEOUT_S.min, requested)) };
}

/** The `threads` of a fea_solve call, clamped to FEA_SOLVE_THREADS; nothing when absent or below 1 (the host default). */
function solveThreads(requested: number | undefined): { readonly threads?: number } {
  if (requested === undefined || requested < 1) return {};
  return { threads: Math.min(FEA_SOLVE_THREADS.max, requested) };
}

/** Options of a run_convergence_study call. Numbers are passed as given (the host validates their ranges). */
function studyOptions(args: ParamsOf<typeof convergenceStudyTool>): ConvergenceStudyOptions {
  const { quantity, refinement, levels, ratio, finest, formalOrder, safetyFactor } = args;
  const numbers = Object.entries({ levels, ratio, finest, formalOrder, safetyFactor }).filter(([, value]) => value !== undefined);
  return {
    quantity,
    ...(Object.fromEntries(numbers) as Partial<ConvergenceStudyOptions>),
    ...(refinement === undefined ? {} : { refinement }),
    ...clampedTimeout(args.timeoutS),
  };
}

/** The CSV of a fea_import_field call: inline `csv`, else the exchange-directory file `path`; a string is the problem. */
async function tableInput(args: ParamsOf<typeof feaImportFieldTool>, deps: FeaDeps): Promise<FieldTableInput | string> {
  const { coordinatesUnit, temperatureUnit } = args;
  if (args.csv !== undefined) return { csv: args.csv, coordinatesUnit, temperatureUnit };
  if (args.path === undefined) return 'provide csv (text) or path (a file in the exchange directory)';
  if (deps.files === undefined || deps.files === null)
    return 'path is unavailable: the server has no exchange directory (LLULL_EXCHANGE_DIR); pass csv';
  return { csv: await deps.files.readExchangeFile(args.path, 'utf8'), coordinatesUnit, temperatureUnit };
}

/** The file of a fea_import_results call: inline `dataBase64`, else the exchange-directory file `path`; a string is the problem. */
async function resultsInput(args: ParamsOf<typeof feaImportResultsTool>, deps: FeaDeps): Promise<ResultsFileInput | string> {
  let encoded = args.dataBase64;
  if (encoded === undefined) {
    if (args.path === undefined) return 'provide dataBase64 (the file, base64) or path (a file in the exchange directory)';
    if (deps.files === undefined || deps.files === null)
      return 'path is unavailable: the server has no exchange directory (LLULL_EXCHANGE_DIR); pass dataBase64';
    encoded = await deps.files.readExchangeFile(args.path, 'base64');
  }
  const bytes = base64ToUint8Array(encoded);
  if (bytes === null) return 'dataBase64 is not valid base64';
  return { format: args.format, bytes };
}

const NO_FEA_PORT =
  'FEA_TOOL_MISSING: the FE transports are not configured on this host (needs the llull server with llull-mesh (Netgen) and ccx).';

/** One FE tool bound to its transport: the params are parsed by the tool's zod object before `run` sees them. */
interface FeaRunner {
  readonly name: string;
  readonly call: (rawArgs: unknown, deps: FeaDeps) => Promise<FeaToolResult>;
}

function runner<P>(tool: HostTool<P>, run: (args: P, port: FeaToolsPort, deps: FeaDeps) => Promise<FeaToolResult | string>): FeaRunner {
  return {
    name: tool.name,
    call: async (rawArgs, deps) => {
      const parsed = tool.parse(rawArgs);
      if (!parsed.ok) return parsed.outcome;
      if (deps.fea === undefined || deps.fea === null) return failure(`${tool.name} ${NO_FEA_PORT}`);
      const result = await run(parsed.params, deps.fea, deps);
      return typeof result === 'string' ? failure(`${tool.name}: ${result}.`) : result;
    },
  };
}

const FEA_RUNNERS: ReadonlyMap<string, FeaRunner> = new Map(
  [
    runner(feaMeshTool, (args, port, deps) => port.mesh(args.analysisId, deps)),
    runner(feaSolveTool, (args, port, deps) =>
      port.solve(
        args.analysisId,
        { ...clampedTimeout(args.timeoutS), ...solveThreads(args.threads), ...(args.solver === undefined ? {} : { solver: args.solver }) },
        deps,
      ),
    ),
    runner(feaStopTool, (args, port) => port.stop(args.analysisId)),
    runner(feaExportTool, (args, port, deps) =>
      port.exportDeck(args.analysisId, deps, {
        ...(args.format === undefined ? {} : { format: args.format }),
        ...(args.encoding === undefined ? {} : { encoding: args.encoding }),
      }),
    ),
    runner(feaImportResultsTool, async (args, port, deps) => {
      const file = await resultsInput(args, deps);
      return typeof file === 'string' ? file : port.importResults(args.analysisId, file, deps);
    }),
    runner(feaImportFieldTool, async (args, port, deps) => {
      const table = await tableInput(args, deps);
      return typeof table === 'string' ? table : port.importField(args.analysisId, table, deps);
    }),
    runner(convergenceStudyTool, (args, port, deps) => port.convergenceStudy(args.analysisId, studyOptions(args), deps)),
    runner(amCalibrateTool, (args, port, deps) => {
      const params = Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'analysisId' && key !== 'timeoutS'));
      return port.calibrateInherentStrain(args.analysisId, { params, ...clampedTimeout(args.timeoutS) }, deps);
    }),
  ].map((entry) => [entry.name, entry]),
);

/**
 * Dispatch an FE tool call (params checked against the tool's zod object); null for any other tool name.
 * @failure invalid params -> CMD_INVALID_PARAMS; no port, transport throw -> isError result, document unchanged
 */
export async function applyFeaToolCall(toolName: string, rawArgs: unknown, deps: FeaDeps): Promise<FeaToolResult | null> {
  const entry = FEA_RUNNERS.get(toolName);
  if (entry === undefined) return null;
  try {
    return await entry.call(rawArgs, deps);
  } catch (error) {
    return failure(`${toolName} failed: ${errorMessage(error)}`);
  }
}
