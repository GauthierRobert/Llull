/**
 * Material library file transport (a host tool, `defineHostTool` like the exchange tools): `register_material_library` copies a library file into the
 * workstation store that `ctx.libraries` reads (`~/.llull/libraries/` on the server). No document change: the document refers to the library by
 * { libraryId, version, sha256 } (import_material_library, resolve_material_libraries).
 */
import { parseMaterialLibrary } from '@core/commands/materials/libraryFormat';
import type { ExportMarking, LibraryStorage, LicenceFlag, MaterialLibrary } from '@core/model/materialLibrary';
import { errorMessage } from '@lib/errorMessage';
import { z } from '@core/commands/schema';
import type { ToolDefinition } from './tools';
import { defineHostTool } from './hostTool';
import type { CommandOutcome } from './restProtocol';

/** What registering a library file answers. */
export interface LibraryRegistration {
  readonly libraryId: string;
  readonly version: string;
  readonly sha256: string;
  readonly storage: LibraryStorage;
  readonly licence: LicenceFlag;
  readonly exportMarking: ExportMarking;
}

/** Port to the library store of the host (implemented in `server/`). Throws Error with an agent-readable message. */
export interface MaterialLibraryStorePort {
  register(library: MaterialLibrary, sha256: string): LibraryRegistration;
}

const TOOL_NAME = 'register_material_library';

const registerLibraryTool = defineHostTool({
  name: TOOL_NAME,
  description:
    'Register a material library file (format llull-material-library, *.llull-matlib.json) on this machine: it is validated, hashed and copied ' +
    'into the library store (LLULL_LIBRARIES_DIR, default ~/.llull/libraries/) that import_material_library and resolve_material_libraries ' +
    'read. Returns data { libraryId, version, sha256, licence, exportMarking, storage }. The document is not changed. A licensed library ' +
    '(licence licensed-no-redistribution) must have storage "private": its values then never enter a saved document. Next: ' +
    'import_material_library { libraryId, version, sha256 }. With the llull CLI pass file=<path>.',
  params: z.object({
    libraryJson: z.string().min(1).describe('The library file text (JSON).'),
    storage: z
      .enum(['private', 'embedded'])
      .optional()
      .describe('Optional check: must equal the storage declared in the file ("private" = values stay on this machine).'),
  }),
  annotations: { idempotent: true },
});

export function buildLibraryToolDefinitions(): ToolDefinition[] {
  return [registerLibraryTool.definition()];
}

/** A library tool's answer: the command-bus shape (the store is not the document, so never `changed`). */
type LibraryToolResult = Omit<CommandOutcome, 'changed'>;

const failure = (message: string): LibraryToolResult => ({ summary: message, affected: [], isError: true });

/**
 * Dispatch the register_material_library call; null for any other tool name.
 * @failure invalid params -> CMD_INVALID_PARAMS; no store port, invalid JSON or library, storage differs from the file -> isError result with the MAT_* code, nothing stored
 */
export function applyLibraryToolCall(
  toolName: string,
  rawArgs: unknown,
  deps: { readonly libraries?: MaterialLibraryStorePort | null },
): LibraryToolResult | null {
  if (toolName !== TOOL_NAME) return null;
  const args = registerLibraryTool.parse(rawArgs);
  if (!args.ok) return args.outcome;
  const { libraryJson: text, storage: requested } = args.params;
  if (deps.libraries === undefined || deps.libraries === null)
    return failure(`${TOOL_NAME} MAT_LIBRARY_UNRESOLVED: this host has no library store (start the llull server or desktop app).`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return failure(`${TOOL_NAME} MAT_LIBRARY_INVALID: the file is not valid JSON.`);
  }
  const parsed = parseMaterialLibrary(raw);
  if (!parsed.ok) return failure(`${TOOL_NAME} ${parsed.code}: ${parsed.path}: ${parsed.message}`);
  if (requested !== undefined && requested !== parsed.library.storage)
    return failure(
      `${TOOL_NAME} MAT_LIBRARY_INVALID: storage "${requested}" differs from the file's "${parsed.library.storage}"; nothing stored.`,
    );
  if (parsed.library.licence === 'licensed-no-redistribution' && parsed.library.storage === 'embedded')
    return failure(
      `${TOOL_NAME} MAT_LICENCE_EMBED_FORBIDDEN: library '${parsed.library.id}' is licensed-no-redistribution; set storage "private" in the file.`,
    );
  try {
    const registration = deps.libraries.register(parsed.library, parsed.sha256);
    return {
      summary:
        `${TOOL_NAME}: ${registration.libraryId}@${registration.version} stored (${registration.storage}, licence ${registration.licence}, ` +
        `marking ${registration.exportMarking.regime}, sha256 ${registration.sha256}). Next: import_material_library with this sha256.`,
      affected: [],
      isError: false,
      data: registration,
    };
  } catch (error) {
    return failure(`${TOOL_NAME} failed: ${errorMessage(error)}`);
  }
}
