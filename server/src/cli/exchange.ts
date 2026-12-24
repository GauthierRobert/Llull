/**
 * The exchange tools (export_step, import_step, import_dwg, import_code), the FE tools (fea_mesh, fea_solve, fea_stop, fea_export, fea_import_field) and
 * the native transports (fatigue_field, fea_map_field, fea_render, topology_solve: `server/src/native/tools.ts`, run by `runExchangeTool`) in the
 * `llull` CLI. They are not registry commands — Python / DWG / solver I/O sits behind ports — so the CLI runs their `@protocol` handlers: in-process for a local --doc (document changes via `execute`), `POST /exchange`
 * for --app / --server. `file=<path>` reads a local file into the tool's content parameter.
 */

import fs from 'fs';
import type { CadDocument } from '@core/model/types';
import { buildHostToolDefinitions } from '@protocol/index';
import type { ToolDefinition } from '@protocol/tools';
import { isRecord } from '@lib/isRecord';
import { runExchangeTool } from '../exchange/exchangeResult';
import { cfdToolDefinitions } from '../cfd/cfdToolDefinitions';
import { defaultMeshAssetStore } from '../meshAssets/store';
import { defaultImageAssetStore } from '../imageAssets/store';
import { photoToPng } from '../imageAssets/photoImport';
import type { ExchangeOptions } from '../exchange/pythonExchange';
import type { CommandOutcome } from '@protocol/restProtocol';

let definitions: readonly ToolDefinition[] | null = null;

/** The host tools (`@protocol` `buildHostToolDefinitions` + the cfd result queries this host defines from the plugin), built once per process. */
export function exchangeToolDefinitions(): readonly ToolDefinition[] {
  definitions ??= buildHostToolDefinitions(cfdToolDefinitions());
  return definitions;
}

export function exchangeTool(name: string): ToolDefinition | undefined {
  return exchangeToolDefinitions().find((tool) => tool.name === name);
}

/** `alias`: a second parameter name (kept in the params as provenance) that also names the file when the content parameter is absent. */
interface FileTarget {
  readonly key: string;
  readonly encoding: 'base64' | 'utf8' | 'meshFile' | 'imageFile' | 'photoFile';
  readonly alias?: string;
  /** Other content parameters of the tool: when one of them is given, the alias is only provenance and nothing is read. */
  readonly alternatives?: readonly string[];
}

/** `file=` target per tool: the parameter it fills and how the file is read. */
const FILE_PARAMS: Readonly<Record<string, FileTarget>> = {
  import_step: { key: 'stepBase64', encoding: 'base64' },
  import_step_exact: { key: 'stepBase64', encoding: 'base64' },
  tessellate_step: { key: 'stepBase64', encoding: 'base64' },
  import_iges: { key: 'igesBase64', encoding: 'base64' },
  import_mesh_file: { key: 'fileKey', encoding: 'meshFile' },
  import_texture: { key: 'fileKey', encoding: 'imageFile' },
  compare_to_photo: { key: 'imageKey', encoding: 'photoFile' },
  import_gltf: { key: 'dataBase64', encoding: 'base64' },
  import_usd: { key: 'dataBase64', encoding: 'base64' },
  link_document: { key: 'fileKey', encoding: 'meshFile', alias: 'path', alternatives: ['text'] },
  refresh_link: { key: 'fileKey', encoding: 'meshFile', alias: 'path', alternatives: ['text'] },
  bind_data_source: { key: 'fileKey', encoding: 'meshFile', alternatives: ['text'] },
  refresh_data_source: { key: 'fileKey', encoding: 'meshFile', alternatives: ['text'] },
  import_font: { key: 'base64', encoding: 'base64', alias: 'path' },
  verify_exchange_file: { key: 'stepBase64', encoding: 'base64' },
  import_dwg: { key: 'dwgBase64', encoding: 'base64' },
  import_code: { key: 'code', encoding: 'utf8' },
  fea_import_field: { key: 'csv', encoding: 'utf8' },
  fea_import_results: { key: 'dataBase64', encoding: 'base64' },
  register_material_library: { key: 'libraryJson', encoding: 'utf8' },
  import_pcf: { key: 'text', encoding: 'utf8' },
  import_svg: { key: 'text', encoding: 'utf8' },
  import_cable_list: { key: 'csv', encoding: 'utf8' },
  import_dexpi: { key: 'text', encoding: 'utf8' },
  import_plant_data: { key: 'fileBase64', encoding: 'base64' },
  import_tag_list: { key: 'fileBase64', encoding: 'base64' },
  ifc_summary: { key: 'ifc', encoding: 'utf8' },
  check_ifc_requirements: { key: 'ids', encoding: 'utf8' },
};

/** The value `file=<path>` becomes: its content, or (mesh files, textures) the key of the copy kept in this machine's mesh / image asset store. */
function readTarget(file: string, target: FileTarget): string {
  const bytes = fs.readFileSync(file);
  if (target.encoding === 'imageFile') return defaultImageAssetStore().writeImage(bytes);
  if (target.encoding === 'photoFile') return defaultImageAssetStore().writeImage(photoToPng(bytes));
  return target.encoding === 'meshFile' ? defaultMeshAssetStore().putFile(bytes) : bytes.toString(target.encoding);
}

/** Whether `file=<path>` fills a content parameter of `name` (the exchange tools and the registry commands that read a file: `import_step_exact`, `import_iges`, `verify_exchange_file`). */
export function takesFileParam(name: string): boolean {
  return FILE_PARAMS[name] !== undefined;
}

/**
 * Replace `file=<path>` with the tool's content parameter, read from the local disk (works the
 * same against a local doc, the desktop app or a remote server).
 * @failure unreadable file -> Error; `file` on a tool without content -> Error
 */
function withMainFileContent(name: string, params: unknown): unknown {
  if (!isRecord(params)) return params;
  const target = FILE_PARAMS[name];
  const alias = target?.alias;
  if (typeof params['file'] === 'string') {
    if (target === undefined) throw new Error(`${name} takes no file= parameter.`);
    const { file, ...rest } = params;
    return { ...rest, [target.key]: readTarget(file, target) };
  }
  const given = (name: string): boolean => params[name] !== undefined;
  if (
    target !== undefined &&
    alias !== undefined &&
    typeof params[alias] === 'string' &&
    !given(target.key) &&
    !(target.alternatives ?? []).some(given)
  )
    return { ...params, [target.key]: readTarget(params[alias], target) };
  return params;
}

/** A second file parameter of a tool and the key of the image store it becomes: `compare_to_photo maskFile=PATH` -> `maskKey`. */
const SECOND_FILE_PARAMS: Readonly<Record<string, { readonly param: string; readonly key: string }>> = {
  compare_to_photo: { param: 'maskFile', key: 'maskKey' },
};

/** `withMainFileContent` plus the tool's second file parameter (a mask image), stored like the photo. */
export function withFileContent(name: string, params: unknown): unknown {
  const main = withMainFileContent(name, params);
  const second = SECOND_FILE_PARAMS[name];
  const file = second !== undefined && isRecord(main) ? main[second.param] : undefined;
  if (second === undefined || !isRecord(main) || typeof file !== 'string') return main;
  const { [second.param]: _file, ...rest } = main;
  return { ...rest, [second.key]: readTarget(file, { key: second.key, encoding: 'photoFile' }) };
}

/**
 * A plan's actions with every `file` param of a file-taking command (`import_mesh_file`, ...) replaced by the file content, loop bodies included.
 * @failure unreadable file -> Error naming it
 */
export function withPlanFileContent(actions: readonly unknown[]): unknown[] {
  return actions.map((action) => {
    if (!isRecord(action)) return action;
    const command = action['command'];
    if (typeof command === 'string' && takesFileParam(command)) return { ...action, params: withFileContent(command, action['params']) };
    const next: Record<string, unknown> = { ...action };
    if (isRecord(action['step'])) next['step'] = withPlanFileContent([action['step']])[0];
    if (Array.isArray(action['actions'])) next['actions'] = withPlanFileContent(action['actions']);
    return next;
  });
}

interface LocalExchangeContext {
  readonly options: ExchangeOptions;
  readonly getDoc: () => CadDocument;
  /** Runs a registry command on the local document (tracks + saves it like any CLI command). */
  readonly runCommand: (name: string, params: unknown) => CommandOutcome;
  /** Prints one solver progress line (`--progress`). */
  readonly onProgress?: (line: string) => void;
  /** Ctrl-C of this CLI process. */
  readonly signal?: AbortSignal;
}

/** Run an exchange tool (native transports included) in-process against a local document. */
export async function runLocalExchange(name: string, params: unknown, context: LocalExchangeContext): Promise<CommandOutcome> {
  const outcome = await runExchangeTool(name, params, context.options, {
    getDoc: context.getDoc,
    applyCommand: context.runCommand,
    ...(context.onProgress !== undefined ? { onProgress: context.onProgress } : {}),
    ...(context.signal !== undefined ? { signal: context.signal } : {}),
  });
  if (outcome === null) throw new Error(`${name} is not an exchange tool.`);
  return outcome;
}
