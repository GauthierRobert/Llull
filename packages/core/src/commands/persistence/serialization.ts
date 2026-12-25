/**
 * @affects replaces all entities in the document with the loaded ones
 * @invariant parsed document satisfies CadDocument structural + value constraints
 * @invariant kernel-optional: a v4 file (`derivedMeshes`) is rebuilt with the context kernel; without one it is refused (KRN_DERIVED_MESH_NO_KERNEL)
 * @failure invalid JSON / wrong format or version / structural or value validation error -> no-op, affected:[]
 */

import { type CadDocument, DOCUMENT_UNITS } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { changed, noop } from '../noop';
import { sha256Hex } from '../../lib/sha256';
import { errorMessage } from '../../lib/errorMessage';
import { isRecord } from '../../lib/isRecord';
import { derivedEntityIds, documentExtensions } from '../../plugins/host';
import { validateDocumentShape, validateDocumentValues } from './validation';
import { migrateRetiredCommands } from './retiredCommands';
import { exceedsNestingDepth } from './nestingDepth';
import type { GeometryKernel } from '../../geometry/kernel';
import { derivedMeshTableOf, rebuildDerivedMeshes, withoutDerivedMeshes } from './derivedMeshes';
import { withoutPrivateValues } from '../materials/libraryRecords';
import { documentJson } from './documentJson';

/** Bump on a breaking field; `migrate()` upgrades older documents. */
const CURRENT_SCHEMA_VERSION = 3;

/** v4 = v3 plus `derivedMeshes` (kernel-result triangles omitted, `meshStorage: 'recipe'`); written only then, so older readers refuse instead of loading empty meshes. */
const DERIVED_MESHES_VERSION = 4;

/** v1 files (legacy ids, building entities stored) load unchanged; v2 adds step-scoped ids; v3 adds kernelSettings + blobs (aerospace 01); v1/v2 need no rewrite for v3 (both slices stay absent). */
const READABLE_VERSIONS: ReadonlySet<unknown> = new Set([1, 2, 3, 4]);

interface SerializeOptions {
  /**
   * Keep evaluated geometry that the definition regenerates (building-element entities). Default false: files store the definition only.
   * Hashing and diffing pass true.
   */
  readonly includeDerived?: boolean;
  /**
   * Keep kernel-result triangles even under `meshStorage: 'recipe'`: recovery slots, autosave, vault objects and crash reports, which must reopen
   * with whatever kernel is there (or none yet) and keep content hashes stable.
   */
  readonly keepKernelMeshes?: boolean;
}

/**
 * Deterministic `{ format: 'llull-document', version, document }` JSON; derived entities omitted unless `includeDerived`.
 * @invariant values of `private` material libraries are never written: their records are stubs { id, libraryRef, marking } (TR-MAT-31)
 * @invariant `kernelSettings.meshStorage === 'recipe'` (and not `includeDerived`): kernel-result meshes are written empty and listed in `derivedMeshes` (v4)
 * @invariant a function of the document alone: kernel provenance (`kernelSettings`) is written by the commands that use the exact kernel
 *   (`import_step_exact`, `set_modeling_tolerance`) from their own ctx, never from the ambient kernel at save time
 */
export function serializeDocument(doc: CadDocument, options: SerializeOptions = {}): string {
  const full = options.includeDerived === true;
  const stored = withoutPrivateValues(full ? doc : withoutDerivedEntities(doc));
  const { document, table } =
    !full && options.keepKernelMeshes !== true && doc.kernelSettings?.meshStorage === 'recipe'
      ? withoutDerivedMeshes(stored)
      : { document: stored, table: null };
  // The envelope `{ format, version, document[, derivedMeshes] }` in that key order, the document through the per-part text memo.
  const head = `{"format":"llull-document","version":${table === null ? CURRENT_SCHEMA_VERSION : DERIVED_MESHES_VERSION}`;
  return `${head},"document":${documentJson(document)}${table === null ? '' : `,"derivedMeshes":${JSON.stringify(table)}`}}`;
}

export function withoutDerivedEntities(doc: CadDocument): CadDocument {
  const derived = derivedEntityIds(doc);
  if (derived.size === 0) return doc;
  const entities = Object.entries(doc.entities).filter(([id]) => !derived.has(id));
  return { ...doc, entities: Object.fromEntries(entities) };
}

const STEP_SCOPED_ID = /-(\d+)\.\d+$/;
const STEP_ID = /^step-(\d+)$/;

/**
 * `nextStepNumber` is at least one past every step number used by a step or entity id, so a file whose counter is missing or stale can
 * never make a new step re-mint an existing id.
 */
function withSafeStepCounter(raw: Record<string, unknown>): Record<string, unknown> {
  let highest = 0;
  const noteStepNumber = (digits: string | undefined, what: string): void => {
    if (digits === undefined) return;
    const n = Number(digits);
    if (!Number.isSafeInteger(n)) throw new Error(`load_document: ${what} has a step number that is not a safe integer.`);
    // `-0.<n>` is a legal user-chosen id suffix: it can never collide with a step-minted id (steps start at 1)
    if (n >= 1) highest = Math.max(highest, n);
  };
  // Entries are not validated yet: skip anything that is not a record with a string id so the value validation below reports
  // "featureHistory[i] is malformed" instead of a TypeError.
  const steps: unknown[] = Array.isArray(raw['featureHistory']) ? raw['featureHistory'] : [];
  for (const step of steps) {
    if (!isRecord(step) || typeof step['id'] !== 'string') continue;
    noteStepNumber(STEP_ID.exec(step['id'])?.[1], `history step '${step['id']}'`);
  }
  for (const id of Object.keys(isRecord(raw['entities']) ? raw['entities'] : {}))
    noteStepNumber(STEP_SCOPED_ID.exec(id)?.[1], `entity id '${id}'`);
  const drawings = raw['drawings'];
  for (const [sheetId, sheet] of Object.entries(isRecord(drawings) && isRecord(drawings['sheets']) ? drawings['sheets'] : {})) {
    noteStepNumber(STEP_SCOPED_ID.exec(sheetId)?.[1], `sheet id '${sheetId}'`);
    const views: unknown[] = isRecord(sheet) && Array.isArray(sheet['views']) ? sheet['views'] : [];
    for (const view of views)
      if (isRecord(view) && typeof view['id'] === 'string') noteStepNumber(STEP_SCOPED_ID.exec(view['id'])?.[1], `view id '${view['id']}'`);
  }
  const pmi = raw['pmi'];
  for (const table of isRecord(pmi) ? [pmi['items'], pmi['savedViews']] : [])
    for (const id of Object.keys(isRecord(table) ? table : {})) noteStepNumber(STEP_SCOPED_ID.exec(id)?.[1], `pmi id '${id}'`);
  const styles = raw['dimensionStyles'];
  for (const id of Object.keys(isRecord(styles) ? styles : {})) noteStepNumber(STEP_SCOPED_ID.exec(id)?.[1], `dimension style id '${id}'`);
  const filters = raw['layerFilters'];
  for (const id of Object.keys(isRecord(filters) ? filters : {})) noteStepNumber(STEP_SCOPED_ID.exec(id)?.[1], `layer filter id '${id}'`);
  const stored = raw['nextStepNumber'];
  if (stored !== undefined && (typeof stored !== 'number' || !Number.isSafeInteger(stored) || stored < 1))
    throw new Error(`load_document: nextStepNumber must be a safe integer >= 1, got ${String(stored)}.`);
  const next = Math.max(stored ?? 1, highest + 1);
  if (!Number.isSafeInteger(next)) throw new Error('load_document: nextStepNumber would exceed the safe integer range.');
  return next === 1 && stored === undefined ? raw : { ...raw, nextStepNumber: next };
}

/**
 * Re-derive geometry the file omitted, via every installed plugin's document extension.
 * @invariant the saved draw order survives: each extension restores against the order its predecessor left, which no longer lists the ids a LATER
 *   extension derives, so the saved order is re-applied once all have run (ids a restore added follow in their own order)
 */
function restoreDerivedEntities(raw: Record<string, unknown>): Record<string, unknown> {
  const restored = documentExtensions().reduce((current, extension) => extension.restore(current), raw);
  const [saved, order, entities] = [raw['order'], restored['order'], restored['entities']];
  if (restored === raw || !Array.isArray(saved) || !Array.isArray(order) || !isRecord(entities)) return restored;
  const placed = saved.filter((id): id is string => typeof id === 'string' && Object.hasOwn(entities, id));
  const known = new Set(placed);
  return { ...restored, order: [...known, ...(order as string[]).filter((id) => !known.has(id))] };
}

/** Optional document collections, in output key order; absent (older files) -> empty default. */
const COLLECTION_DEFAULTS: ReadonlyArray<readonly [string, 'record' | 'array']> = [
  ['parameters', 'record'],
  ['animations', 'record'],
  ['featureHistory', 'array'],
  ['configurations', 'record'],
  ['materials', 'record'],
  ['groups', 'record'],
  ['recipes', 'record'],
  ['components', 'record'],
  ['constraints', 'record'],
  ['constraintOrder', 'array'],
  ['joints', 'record'],
  ['jointOrder', 'array'],
  ['driveRelations', 'record'],
  ['driveRelationOrder', 'array'],
];

/** `layerOrder` without duplicates, with any layer it omits appended (benign drift); ids that are not layers are kept for validation. */
function repairedLayerOrder(raw: Record<string, unknown>): string[] {
  const order = [...new Set(raw['layerOrder'] as string[])];
  const missing = Object.keys(raw['layers'] as Record<string, unknown>).filter((id) => !order.includes(id));
  return [...order, ...missing];
}

/** `order` with any entity it omits appended (benign drift; every entity is value-checked regardless of `order`). */
function repairedOrder(raw: Record<string, unknown>): string[] {
  const order = raw['order'] as string[];
  const listed = new Set(order);
  return [...order, ...Object.keys(raw['entities'] as Record<string, unknown>).filter((id) => !listed.has(id))];
}

/**
 * Upgrade a raw document object (already shape-validated) to the current schema: the SINGLE place for back-compat defaults. A new optional
 * `CadDocument` field gets its default here.
 */
function migrate(raw: Record<string, unknown>): Record<string, unknown> {
  const units = DOCUMENT_UNITS.find((unit) => unit === raw['units']) ?? 'mm';
  const displayPrecision: number =
    typeof raw['displayPrecision'] === 'number' && raw['displayPrecision'] >= 0 && Number.isInteger(raw['displayPrecision'])
      ? raw['displayPrecision']
      : 3;
  const collections = Object.fromEntries(
    COLLECTION_DEFAULTS.map(([key, shape]) => {
      const value = raw[key];
      return [key, shape === 'record' ? (isRecord(value) ? value : {}) : Array.isArray(value) ? value : []];
    }),
  );
  // an unreadable value is dropped, a good one keeps its place (a reloaded document serializes to the same text)
  const kept = Object.entries(raw).filter(([key, value]) => key !== 'historyUnits' || DOCUMENT_UNITS.some((unit) => unit === value));
  return {
    ...Object.fromEntries(kept),
    units,
    displayPrecision,
    order: repairedOrder(raw),
    layerOrder: repairedLayerOrder(raw),
    ...collections,
  };
}

interface DeserializeOptions {
  /** Rebuilds the meshes a `meshStorage: 'recipe'` file omits; without it such a file is refused (KRN_DERIVED_MESH_NO_KERNEL). */
  readonly kernel?: GeometryKernel | null;
  /** Accept rebuilt triangles that differ from the saved ones (another kernel build); without it such a file is refused (KRN_DERIVED_MESH_DRIFT). */
  readonly acceptMeshDrift?: boolean;
}

/** Far beyond any document a command writes; well below the depth at which `JSON.stringify` overflows the stack. */
const MAX_NESTING_DEPTH = 1000;

/**
 * Parse and validate a `serializeDocument` string (old files gain defaults via `migrate()`).
 * @invariant kernel-optional: a v4 file (`derivedMeshes`) needs `options.kernel` to rebuild kernel-result triangles; v1-v3 files never read it
 * @invariant every document a registered command produced reloads and re-serializes equal (tests/unit/persistenceRoundTrip.test.ts); the
 *   feature-history command-name check is skipped while the command table is empty (registry not imported)
 * @failure throws an Error naming the failing field (bad JSON, format, version, structure, values); `load_document` turns it into a no-op
 *   summary
 */
export function deserializeDocument(json: string, options: DeserializeOptions = {}): CadDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('load_document: invalid JSON — could not parse input string.');
  }
  if (!isRecord(parsed)) throw new Error('load_document: expected a JSON object at the root level.');
  if (exceedsNestingDepth(parsed, MAX_NESTING_DEPTH))
    throw new Error(
      `load_document: the file has values nested deeper than ${MAX_NESTING_DEPTH} levels — refusing it (it could never be saved again).`,
    );
  if (parsed['format'] !== 'llull-document')
    throw new Error(`load_document: unrecognized format '${String(parsed['format'])}' — expected 'llull-document'.`);
  if (!READABLE_VERSIONS.has(parsed['version']))
    throw new Error(`load_document: unsupported version ${String(parsed['version'])} — expected 1 to ${DERIVED_MESHES_VERSION}.`);
  const rawDoc = parsed['document'];
  if (!validateDocumentShape(rawDoc))
    throw new Error(
      'load_document: document structure is invalid — missing or malformed required fields ' +
        '(entities, order, layers, layerOrder, selection, camera).',
    );
  const withMeshes = rebuildDerivedMeshes(rawDoc, derivedMeshTableOf(parsed['derivedMeshes'], parsed['version']) ?? {}, {
    kernel: options.kernel,
    ...(options.acceptMeshDrift === true ? { acceptDrift: true } : {}),
  });
  const migratedDoc = withSafeStepCounter(restoreDerivedEntities(migrateRetiredCommands(migrate(withMeshes))));
  const valueErrors = validateDocumentValues(migratedDoc);
  if (valueErrors.length > 0) throw new Error(`load_document: document contains invalid values:\n  ${valueErrors.join('\n  ')}`);
  return migratedDoc as unknown as CadDocument;
}

export const loadDocument = defineCommand({
  name: 'load_document',
  description:
    'Replace the current document with one parsed from a serialized JSON string ' +
    'produced by serializeDocument (envelope format: llull-document v3; v1 and v2 are still read). ' +
    'On parse or validation failure the document is left unchanged.',
  annotations: { metaHistory: true, idempotent: true, layerManagement: true, kernelOptional: true },
  params: z.object({
    json: z
      .string()
      .describe(
        'A JSON string produced by serializeDocument — the full llull-document envelope ' +
          '({ format: "llull-document", version: 3, document: { ... } }; versions 1 and 2 are also read). ' +
          'Must contain a valid CadDocument with entities, order, layers, layerOrder, selection, and camera.',
      ),
    acceptMeshDrift: z
      .boolean()
      .describe(
        'Only for a "recipe" mesh-storage file (version 4): take rebuilt kernel triangles that differ from the saved ones (opened with another kernel ' +
          'or kernel build; the document content hash then changes). Default false: such a file is refused with KRN_DERIVED_MESH_DRIFT.',
      )
      .optional(),
  }),
  run: (doc, { json, acceptMeshDrift }, ctx): CommandResult => {
    let parsed: CadDocument;
    try {
      const read = deserializeDocument(json, { kernel: ctx.kernel, ...(acceptMeshDrift === true ? { acceptMeshDrift: true } : {}) });
      // A file without an identity (saved before VIS-ID, or built outside the commands) gets one from its own bytes, so signing on it works.
      parsed = read.uid === undefined ? { ...read, uid: sha256Hex(json).slice(0, 32) } : read;
    } catch (err) {
      return noop(doc, errorMessage(err));
    }
    const entityCount = Object.keys(parsed.entities).length;
    const layerCount = Object.keys(parsed.layers).length;
    const warnings = documentExtensions().flatMap((extension) => extension.afterLoad?.(parsed) ?? []);
    return changed(
      parsed,
      `Loaded document: ${entityCount} ${entityCount === 1 ? 'entity' : 'entities'}, ${layerCount} ${layerCount === 1 ? 'layer' : 'layers'}.` +
        warnings.map((warning) => ` Warning: ${warning}.`).join(''),
      parsed.order,
    );
  },
});
