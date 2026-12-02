/**
 * CAD exchange tools (host tools, `defineHostTool`: one zod object per tool): host I/O behind injected ports (server/); every document change
 * still goes through registry commands via the injected `applyCommand`. STEP is native (the exact kernel, LC2); only import_code runs Python.
 *   export_step  doc → export_step_ap242 (AP214, exact kernel) → STEP, saved through the `ExchangeFilesPort`
 *   import_step  STEP → tessellate_step (exact kernel; names + colours kept) → import_mesh
 *   import_dwg   DWG → DwgConverterPort (LibreDWG / ODA) → ASCII DXF → import_dxf | import_survey_dxf
 *   import_code  CadQuery/build123d source → `CadExchangePort` (Python) runs it → LLULL_TRACE → apply_code_trace
 */
import type { CadDocument } from '@core/model/types';
import type { PythonBackend } from '@core/codegen/pythonRuntime';
import { execute } from '@core/commands/registry';
import { exportRefusal } from '@core/commands/noop';
import { confirmExportControlled, z } from '@core/commands/schema';
import type { CommandError, ExecutionContext } from '@core/commands/types';
import { errorMessage } from '@lib/errorMessage';
import { safeFileName } from '@lib/safeFileName';
import { textToBase64 } from '@lib/base64';
import type { ToolDefinition } from './tools';
import { defineHostTool, type HostTool } from './hostTool';
import { applyFeaToolCall, type FeaToolsPort } from './feaTools';
import { applyLibraryToolCall, type MaterialLibraryStorePort } from './libraryTools';
import type { CommandOutcome } from './restProtocol';

export interface ProgramRun {
  readonly trace: unknown; // LLULL_TRACE (llull runtime) or an import_mesh trace
  readonly traced: boolean; // used the llull runtime (parametric); false = tessellated fallback
  readonly log: string; // script stdout (truncated)
}

/** Port to the Python process that runs CadQuery / build123d code (import_code). Implementations throw Error with an agent-readable message. */
export interface CadExchangePort {
  runProgram(request: { language: PythonBackend; source: string }): Promise<ProgramRun>;
}

/** The server exchange directory (`LLULL_EXCHANGE_DIR`): tool `path` arguments resolve inside it, export_step saves into it. */
export interface ExchangeFilesPort {
  readExchangeFile(path: string, encoding: 'base64' | 'utf8'): Promise<string>;
  /** Returns the absolute path written. */
  writeExchangeFile(fileName: string, base64: string): Promise<string>;
}

/** Port to a DWG → ASCII DXF converter (implemented in `server/`). Throws Error with an agent-readable message. */
export interface DwgConverterPort {
  convertDwg(dwgBase64: string): Promise<string>;
  readExchangeFile?(path: string): Promise<string>;
}

export type ExchangeCommandResult = Omit<CommandOutcome, 'changed'>;

/** null ports: the tools explain how to enable them. */
export interface ExchangeDeps {
  readonly port: CadExchangePort | null; // Python, import_code only
  readonly files?: ExchangeFilesPort | null; // the exchange directory (path arguments, export_step save)
  readonly dwg?: DwgConverterPort | null;
  readonly fea?: FeaToolsPort | null; // fea_mesh / fea_solve / fea_export transports
  readonly libraries?: MaterialLibraryStorePort | null; // register_material_library
  readonly getDoc: () => CadDocument;
  readonly applyCommand: (name: string, params: unknown) => ExchangeCommandResult; // the command bus (undo + broadcast)
  readonly allowCodeExecution: boolean; // import_code runs arbitrary Python
  /** The execution context of the commands the exchange runs itself (export_step_ap242, export_code): the host's, which holds the mesh asset store (a stored mesh is exported at full resolution). */
  readonly context?: () => ExecutionContext;
}

const exportStepTool = defineHostTool({
  name: 'export_step',
  description:
    'Export the model as a STEP (AP214) file with exact B-rep geometry, written by the exact OCC kernel (export_step_ap242 with ' +
    'schema ap214, no validation properties): booleans and curved faces are exact, every solid keeps its name and colour and every ' +
    'instance-array member is written. Returns data.stepBase64 and, when the server has an exchange directory, writes the file there. ' +
    'Needs the exact kernel (kernel_info); for AP242, validation properties or PMI call export_step_ap242 directly.',
  params: z.object({
    name: z.string().optional().describe('File name without extension (default "model").'),
    save: z.boolean().optional().describe('Also write <name>.step into the server exchange directory (default true when configured).'),
    // export_step_ap242's own type (true or a signature object): the gate there decides
    confirmExportControlled: confirmExportControlled.describe(
      'Documents that use ITAR / EAR material records are refused (MAT_EXPORT_CONTROLLED). Only a human signature in the desktop app lifts this; an agent passing true gets MAT_HUMAN_GATE.',
    ),
    acceptUnverified: confirmExportControlled.describe(
      'Imported bodies whose sender validation properties were red or not checkable (and ply solids written from triangles) are refused (XCH_UNVERIFIED_BODIES) ' +
        'until a human signs them off in the desktop app: this is that signature object. An agent cannot give it (XCH_HUMAN_GATE).',
    ),
  }),
  // Not read-only: it may write <name>.step into the exchange directory.
  annotations: { idempotent: true },
});

const importStepTool = defineHostTool({
  name: 'import_step',
  description:
    'Import a STEP (.step/.stp) file as meshes: the exact kernel reads, heals and tessellates it (tessellate_step) and every solid ' +
    'becomes a mesh entity carrying the STEP name and colour (import_mesh; added to the current model; undoable). A solid that fails ' +
    'BRepCheck is still imported. Pass stepBase64, or path relative to the server exchange directory. Imported meshes are not ' +
    'parametric; to keep exact B-rep solids and the assembly tree use import_step_exact. Needs the exact kernel (kernel_info).',
  params: z.object({
    stepBase64: z.string().min(1).optional().describe('The STEP file content, base64-encoded.'),
    path: z.string().min(1).optional().describe('File path inside the server exchange directory.'),
    chordTolerance: z
      .number()
      .optional()
      .describe('Maximum chord error of the triangles in document units (default 0.05 mm in the document unit).'),
  }),
});

const importDwgTool = defineHostTool({
  name: 'import_dwg',
  description:
    'Import an AutoCAD DWG file: the server converts it to ASCII DXF (LibreDWG dwg2dxf or the ODA File ' +
    'Converter) and runs import_dxf (target "drawing": editable 2D entities on their layers) or ' +
    'import_survey_dxf (target "survey": a terrain point group). Pass dwgBase64, or path relative to the ' +
    'server exchange directory. Needs a DWG converter installed on the server.',
  params: z.object({
    dwgBase64: z.string().min(1).optional().describe('The DWG file content, base64-encoded.'),
    path: z.string().min(1).optional().describe('File path inside the server exchange directory.'),
    target: z.enum(['drawing', 'survey']).optional().describe('"drawing" (default; import_dxf) or "survey" (import_survey_dxf).'),
    sourceUnit: z.string().optional().describe('Drawing unit when $INSUNITS is missing or wrong (e.g. "m", "mm", "ft").'),
    layers: z.array(z.string()).optional().describe('Only import these layers (case-insensitive). Default: every layer.'),
    name: z.string().optional().describe('Survey point group name (target "survey").'),
    sources: z.array(z.string()).optional().describe('Survey: what becomes a point (points, vertices, faces, text).'),
    keepZeroElevation: z.boolean().optional().describe('Survey: keep points at z = 0. Default false.'),
  }),
});

const importCodeTool = defineHostTool({
  name: 'import_code',
  description:
    'Rebuild the model from CadQuery or build123d source. Code produced by export_code (or any script using ' +
    'its param()/box()/cut()/... runtime) is re-created as an editable llull feature history: parameters, ' +
    'expressions and feature order are kept, so set_parameter + replay_history regenerate it. Any other ' +
    'script is evaluated and its `result` / show_object() shapes are imported as meshes. mode "replace" ' +
    '(default) swaps the model; "append" adds to it. Executes Python: the server must enable it.',
  params: z.object({
    code: z.string().min(1).optional().describe('Python source text.'),
    path: z.string().min(1).optional().describe('Script path inside the server exchange directory.'),
    language: z
      .enum(['cadquery', 'build123d'])
      .optional()
      .describe('Python CAD library the code targets: "cadquery" (default) or "build123d".'),
    mode: z.enum(['replace', 'append']).optional().describe('"replace" (default) or "append".'),
  }),
  annotations: { destructive: true },
});

const EXCHANGE_TOOLS = [exportStepTool, importStepTool, importDwgTool, importCodeTool] as const;

export function buildExchangeToolDefinitions(): ToolDefinition[] {
  return EXCHANGE_TOOLS.map((tool) => tool.definition());
}

type ParamsOf<T> = T extends HostTool<infer P> ? P : never;

const failure = (message: string): ExchangeCommandResult => ({ summary: message, affected: [], isError: true });

const NO_PYTHON =
  'requires the llull Python bridge. Install CadQuery (`pip install cadquery`) on the server host and ' +
  'start the server with LLULL_PYTHON=<python executable> (see docs/CAD_EXCHANGE.md).';

const NO_EXCHANGE_DIR = 'path is unavailable: the server has no exchange directory (LLULL_EXCHANGE_DIR)';

/** Read `inline` or the exchange-directory file named by `path`. */
async function readInput(
  files: ExchangeFilesPort | null | undefined,
  inline: string | undefined,
  path: string | undefined,
  encoding: 'base64' | 'utf8',
): Promise<string> {
  if (inline !== undefined) return inline;
  if (path === undefined) throw new Error(`provide ${encoding === 'base64' ? 'stepBase64' : 'code'} or path`);
  if (files === undefined || files === null) throw new Error(NO_EXCHANGE_DIR);
  return files.readExchangeFile(path, encoding);
}

const UNAVAILABLE_CODES: ReadonlySet<string> = new Set(['CMD_KERNEL_UNAVAILABLE', 'XCH_WRITER_UNAVAILABLE', 'KRN_NO_EXACT_KERNEL']);

interface StepFile {
  readonly stepBase64: string;
  readonly fileName: string;
  readonly bytes: number;
  /** export_step_ap242's per-item outcome: sheets written, entities left out, ply solids written from triangles. */
  readonly sheetCount: number;
  readonly skipped: readonly string[];
  readonly faceted: readonly string[];
  readonly summary: string;
  readonly savedTo?: string;
}

/**
 * The model's STEP (AP214, no validation properties) from the exact kernel through export_step_ap242: the export_step tool and GET /export/step.
 * @invariant every instance-array member is written (up to 10,000; over that EXPORT_ARRAY_BUDGET), names and colours kept
 * @failure no exact kernel / no solids / export gate → { error, reason? } carrying the kernel command's summary and its structured error; a failed save throws
 */
export async function exportStepFile(
  getDoc: () => CadDocument,
  files: ExchangeFilesPort | null,
  options: { name?: string; save?: boolean; confirmExportControlled?: unknown; acceptUnverified?: unknown; context?: ExecutionContext },
): Promise<StepFile | { error: string; unavailable: boolean; reason?: CommandError }> {
  const params = {
    schema: 'ap214',
    includeValidationProperties: false,
    ...(options.confirmExportControlled !== undefined ? { confirmExportControlled: options.confirmExportControlled } : {}),
    ...(options.acceptUnverified !== undefined ? { acceptUnverified: options.acceptUnverified } : {}),
  };
  const exact = execute(getDoc(), 'export_step_ap242', params, options.context);
  const data = exact.data as
    | { step?: string; solidCount?: number; sheetCount?: number; skipped?: readonly string[]; faceted?: readonly string[] }
    | undefined;
  if (data?.step === undefined) {
    // without a kernel execute refuses before the command's own export gate ran: unconfirmed controlled content is still refused as such
    // (TR-MAT-51); a given confirmation is never verified here, so no one-time signature is spent on an export that cannot happen
    const unconfirmed = options.confirmExportControlled === undefined || options.confirmExportControlled === false;
    const gated =
      exact.error?.code === 'CMD_KERNEL_UNAVAILABLE' && unconfirmed
        ? exportRefusal(getDoc(), 'export_step', 'step', undefined, options.context)
        : null;
    if (gated !== null) return { error: gated.summary, unavailable: false, ...(gated.error !== undefined ? { reason: gated.error } : {}) };
    // no kernel or a kernel with no STEP writer: the host has no exact kernel, not a bad model
    const unavailable = exact.error !== undefined && UNAVAILABLE_CODES.has(exact.error.code);
    return {
      error: `export_step: ${exact.summary.replace(/^export_step_ap242: /, '')}`,
      unavailable,
      ...(exact.error !== undefined ? { reason: exact.error } : {}),
    };
  }
  const fileName = `${safeFileName(options.name, 'model')}.step`;
  const stepBase64 = textToBase64(data.step);
  const bytes = Math.floor((stepBase64.length * 3) / 4) - (stepBase64.endsWith('==') ? 2 : stepBase64.endsWith('=') ? 1 : 0);
  const savedTo = options.save !== false && files !== null ? await files.writeExchangeFile(fileName, stepBase64) : undefined;
  const sheetCount = data.sheetCount ?? 0;
  const skipped = data.skipped ?? [];
  const faceted = data.faceted ?? [];
  const summary =
    `export_step: ${data.solidCount ?? 0} solid(s)${sheetCount > 0 ? ` and ${sheetCount} sheet(s)` : ''} → ${fileName} (${bytes} bytes, exact B-rep via the OCC kernel)` +
    (faceted.length > 0 ? `; ${faceted.length} ply solid(s) written from triangles: ${faceted.join(', ')}` : '') +
    (skipped.length > 0 ? `; skipped ${skipped.join(', ')}` : '') +
    (savedTo !== undefined ? `; saved to ${savedTo}.` : '; returned as data.stepBase64.');
  return { stepBase64, fileName, bytes, sheetCount, skipped, faceted, summary, ...(savedTo !== undefined ? { savedTo } : {}) };
}

async function exportStep(deps: ExchangeDeps, args: ParamsOf<typeof exportStepTool>): Promise<ExchangeCommandResult> {
  const file = await exportStepFile(deps.getDoc, deps.files ?? null, {
    save: args.save !== false,
    ...(deps.context !== undefined ? { context: deps.context() } : {}),
    ...(args.confirmExportControlled !== undefined ? { confirmExportControlled: args.confirmExportControlled } : {}),
    ...(args.acceptUnverified !== undefined ? { acceptUnverified: args.acceptUnverified } : {}),
    ...(args.name !== undefined && args.name !== '' ? { name: args.name } : {}),
  });
  if ('error' in file)
    return file.reason === undefined
      ? failure(file.error)
      : { ...failure(file.error), data: { code: file.reason.code }, error: file.reason };
  const { summary, ...meta } = file;
  return { summary, affected: [], isError: false, data: { format: 'step', ...meta } };
}

/** An import tool's outcome: a command that created nothing counts as a failure. */
function importOutcome(summary: string, result: ExchangeCommandResult): ExchangeCommandResult {
  return { summary, affected: result.affected, isError: result.isError || result.affected.length === 0 };
}

/**
 * import_step: the exact kernel meshes the file (tessellate_step, read-only) and import_mesh lands the bodies, so the recorded step needs no kernel to replay.
 * @failure no exact kernel / unreadable file / no solid → isError with tessellate_step's coded summary, document unchanged
 */
async function importStep(deps: ExchangeDeps, args: ParamsOf<typeof importStepTool>): Promise<ExchangeCommandResult> {
  const stepBase64 = await readInput(deps.files, args.stepBase64, args.path, 'base64');
  const { chordTolerance } = args;
  const read = execute(
    deps.getDoc(),
    'tessellate_step',
    { stepBase64, ...(chordTolerance !== undefined ? { chordTolerance } : {}) },
    deps.context?.(),
  );
  const data = read.data as
    | { bodies: Array<{ solid: number } & Record<string, unknown>>; invalid: number[]; sheets: number[]; untessellated: number[] }
    | undefined;
  if (data === undefined)
    return {
      summary: `import_step: ${read.summary.replace(/^tessellate_step: /, '')}`,
      affected: [],
      isError: true,
      ...(read.error !== undefined ? { error: read.error } : {}),
    };
  // `solid` numbers the read's solids for the notes below; import_mesh gets plain bodies
  const result = deps.applyCommand('import_mesh', { bodies: data.bodies.map(({ solid: _solid, ...body }) => body) });
  const meshesOf = (solids: readonly number[]): string[] =>
    result.affected.length !== data.bodies.length
      ? []
      : result.affected.filter((_, index) => solids.includes(data.bodies[index]?.solid ?? 0));
  const invalid = meshesOf(data.invalid);
  const sheets = meshesOf(data.sheets);
  const notes =
    (invalid.length > 0 ? ` Meshed as read (the solid fails BRepCheck after healing): ${invalid.join(', ')}.` : '') +
    (sheets.length > 0 ? ` Sheet meshes (open shells / loose faces, no volume): ${sheets.join(', ')}.` : '') +
    (data.untessellated.length > 0 ? ` ${data.untessellated.length} solid(s) of the file could not be meshed and were left out.` : '');
  return importOutcome(`import_step: ${result.summary}${notes}`, result);
}

const DWG_COMMAND_PARAMS = {
  drawing: ['sourceUnit', 'layers'],
  survey: ['name', 'layers', 'sources', 'sourceUnit', 'keepZeroElevation'],
} as const;

const NO_DWG =
  'requires a DWG converter on the server host: install LibreDWG (`apt install libredwg-tools`) or the ' +
  'ODA File Converter (LLULL_ODA_CONVERTER=<executable>) and leave LLULL_DWG2DXF unset/not "off" ' +
  '(see docs/CAD_EXCHANGE.md). Alternatively save the drawing as ASCII DXF and use import_dxf.';

async function importDwg(deps: ExchangeDeps, dwg: DwgConverterPort, args: ParamsOf<typeof importDwgTool>): Promise<ExchangeCommandResult> {
  const target = args.target ?? 'drawing';
  let dwgBase64 = args.dwgBase64;
  if (dwgBase64 === undefined) {
    const file = args.path;
    if (file === undefined) return failure('import_dwg: provide dwgBase64 or path.');
    if (dwg.readExchangeFile === undefined) {
      return failure('import_dwg: path is unavailable: the server has no exchange directory (LLULL_EXCHANGE_DIR).');
    }
    dwgBase64 = await dwg.readExchangeFile(file);
  }
  const text = await dwg.convertDwg(dwgBase64);
  const params: Record<string, unknown> = { text };
  for (const key of DWG_COMMAND_PARAMS[target]) if (args[key] !== undefined) params[key] = args[key];
  const command = target === 'survey' ? 'import_survey_dxf' : 'import_dxf';
  const result = deps.applyCommand(command, params);
  return importOutcome(`import_dwg (${command}): ${result.summary}`, result);
}

async function importCode(
  deps: ExchangeDeps,
  port: CadExchangePort,
  args: ParamsOf<typeof importCodeTool>,
): Promise<ExchangeCommandResult> {
  if (!deps.allowCodeExecution) {
    return failure(
      'import_code: running Python is disabled on this server. Start it with LLULL_ALLOW_CODE_EXECUTION=1 ' +
        '(only on a machine you trust — the script runs with backend privileges).',
    );
  }
  const language = args.language ?? 'cadquery';
  const mode = args.mode ?? 'replace';
  const source = await readInput(deps.files, args.code, args.path, 'utf8');
  const run = await port.runProgram({ language, source });
  const result = deps.applyCommand('apply_code_trace', { trace: run.trace, mode });
  const kind = run.traced
    ? 'parametric (feature history + parameters rebuilt)'
    : 'non-llull script: result shapes imported as meshes (wrap shapes with the llull runtime to keep them editable)';
  const log = run.log.trim() !== '' ? ` Script output: ${run.log.trim().slice(-2000)}` : '';
  return importOutcome(`import_code (${language}, ${kind}): ${result.summary}${log}`, result);
}

/**
 * Dispatch an exchange tool call (params checked against the tool's zod object first); returns null for any other tool name.
 * @failure invalid params -> CMD_INVALID_PARAMS; no exact kernel (STEP), missing Python / disabled execution (import_code), no DWG converter,
 *   script / file errors -> isError result, document unchanged
 */
export async function applyExchangeToolCall(toolName: string, rawArgs: unknown, deps: ExchangeDeps): Promise<ExchangeCommandResult | null> {
  const fea = await applyFeaToolCall(toolName, rawArgs, deps);
  if (fea !== null) return fea;
  const library = applyLibraryToolCall(toolName, rawArgs, deps);
  if (library !== null) return library;
  try {
    switch (toolName) {
      case 'export_step':
        return await runParsed(exportStepTool, rawArgs, (args) => exportStep(deps, args));
      case 'import_step':
        return await runParsed(importStepTool, rawArgs, (args) => importStep(deps, args));
      case 'import_dwg': {
        const { dwg } = deps;
        if (dwg === undefined || dwg === null) return failure(`import_dwg ${NO_DWG}`);
        return await runParsed(importDwgTool, rawArgs, (args) => importDwg(deps, dwg, args));
      }
      case 'import_code': {
        const { port } = deps;
        if (port === null) return failure(`import_code ${NO_PYTHON}`);
        return await runParsed(importCodeTool, rawArgs, (args) => importCode(deps, port, args));
      }
      default:
        return null;
    }
  } catch (error) {
    return failure(`${toolName} failed: ${errorMessage(error)}`);
  }
}

/** `run` with the params `tool` parsed, or the tool's invalid-params refusal. */
async function runParsed<P>(
  tool: HostTool<P>,
  rawArgs: unknown,
  run: (args: P) => Promise<ExchangeCommandResult>,
): Promise<ExchangeCommandResult> {
  const parsed = tool.parse(rawArgs);
  return parsed.ok ? run(parsed.params) : parsed.outcome;
}
