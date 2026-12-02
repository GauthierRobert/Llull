/** The safety wrapper `execute` sees around every registered command. */

import type { CadDocument } from '../model/types';
import type { CommandDefinition, CommandResult, ExecutionContext, ParamsSchema } from './types';
import { isReservedKey } from '../lib/reservedKey';
import { formatIssues, issuePaths } from './schema';
import { derivationViolation } from './derivation';
import { layerLockViolation } from './layerLock';
import { activeGuards } from './derivationGuards';
import { commandError, rejection } from './noop';
import { errorMessage } from '../lib/errorMessage';
import { similarNames } from '../lib/similarNames';

/** Any NaN / ±Infinity number, or an undefined / null array element, at any depth (iterative walk: no depth cut, no recursion limit). */
function containsNonFinite(root: unknown): boolean {
  const pending: unknown[] = [root];
  const seen = new Set<object>();
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return true;
      continue;
    }
    if (typeof value !== 'object' || value === null || seen.has(value)) continue;
    seen.add(value);
    if (ArrayBuffer.isView(value)) {
      if (value instanceof DataView) continue;
      const view = value as unknown as ArrayLike<unknown>;
      for (let i = 0; i < view.length; i++) if (typeof view[i] === 'number' && !Number.isFinite(view[i])) return true;
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value as unknown[]) {
        if (item === undefined || item === null) return true;
        pending.push(item);
      }
      continue;
    }
    for (const child of Object.values(value)) pending.push(child);
  }
  return false;
}

/** Entities a result may have corrupted: its `affected` ids plus every entity whose object it replaced without listing it. */
function checkedEntityIds(doc: CadDocument, result: CommandResult): string[] {
  if (result.document.entities === doc.entities) return result.affected;
  const replaced = Object.keys(result.document.entities).filter((id) => result.document.entities[id] !== doc.entities[id]);
  return [...new Set([...result.affected, ...replaced])];
}

/** A top-level 2-number `position` is a planar shorthand: pad z=0 (never mutates `params`). */
function padPlanarPosition(params: object): object {
  const position = (params as { position?: unknown }).position;
  const isPlanar = Array.isArray(position) && position.length === 2 && position.every((n) => typeof n === 'number');
  return isPlanar ? { ...params, position: [...position, 0] } : params;
}

/** Every entity carries a Vec3 `position`; a short/odd vector would poison downstream math. */
function hasMalformedPosition(entity: unknown): boolean {
  if (typeof entity !== 'object' || entity === null) return false;
  const position = (entity as { position?: unknown }).position;
  return position !== undefined && (!Array.isArray(position) || position.length !== 3);
}

const MAX_PARAM_DEPTH = 64;
const TOO_DEEP = Symbol('params nested too deeply');

/**
 * Dotted path of the object that owns a `__proto__` key (JSON.parse creates it as an own key), TOO_DEEP when nesting exceeds MAX_PARAM_DEPTH, or null.
 * zod drops such a key from the parsed output, so the command would never see it: refuse it before validation instead. Arrays are walked by
 * index and primitive elements are skipped (a mesh payload holds millions of numbers).
 */
function ownProtoKeyPath(value: unknown, path = '', depth = 0): string | typeof TOO_DEEP | null {
  if (typeof value !== 'object' || value === null) return null;
  if (depth > MAX_PARAM_DEPTH) return TOO_DEEP;
  const child = (key: string): string => (path === '' ? key : `${path}.${key}`);
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const element: unknown = value[index];
      if (typeof element !== 'object' || element === null) continue;
      const found = ownProtoKeyPath(element, child(String(index)), depth + 1);
      if (found !== null) return found;
    }
    return null;
  }
  if (Object.prototype.hasOwnProperty.call(value, '__proto__')) return path;
  for (const key of Object.keys(value)) {
    const found = ownProtoKeyPath((value as Record<string, unknown>)[key], child(key), depth + 1);
    if (found !== null) return found;
  }
  return null;
}

/** Param keys whose string values are looked up as keys in document records (ids). */
const ID_LIKE_KEY = /^id$|Ids?$|^ids$/;

/**
 * True when an id-like param value is an Object.prototype key (`constructor`, `__proto__`, ...), which would alias plain-object entity-bag
 * lookups. Free text (names, content) is never scanned.
 */
function hasPrototypeIdKey(value: unknown, keyHint = '', depth = 0): boolean {
  if (typeof value === 'string') return ID_LIKE_KEY.test(keyHint) && isReservedKey(value);
  if (typeof value !== 'object' || value === null || depth > 8) return false;
  if (Array.isArray(value)) return value.some((v) => hasPrototypeIdKey(v, keyHint, depth + 1));
  return Object.entries(value).some(([k, v]) => hasPrototypeIdKey(v, k, depth + 1));
}

const invalidParamsFix = (command: string, paths: readonly string[]): string =>
  'Fix the params at ' +
  paths.map((path) => '`' + path + '`').join(', ') +
  '; the schema of the command: `llull describe ' +
  command +
  '`.';

const POSITION_CONTRACT = ' Format [x, y, z]; [x, y] is accepted and placed at z=0.';

/** Append the position contract so the agent-visible schema matches `padPlanarPosition`. */
function describePositionContract(schema: ParamsSchema): ParamsSchema {
  const position = schema.properties['position'];
  if (!position || position.type !== 'array') return schema;
  return {
    ...schema,
    properties: { ...schema.properties, position: { ...position, description: position.description + POSITION_CONTRACT } },
  };
}

const MAX_KNOWN_LISTED = 14;

/** Rejection for top-level keys the command does not declare (a typo would otherwise be silently dropped); null when every key is known. */
function unknownParamsRejection(def: CommandDefinition<unknown>, doc: CadDocument, params: object): CommandResult | null {
  const tolerated = def.annotations?.metadataKeys;
  if (tolerated === true) return null;
  const known = Object.keys(def.paramsSchema.properties);
  const unknown = Object.keys(params).filter((key) => !known.includes(key) && !(Array.isArray(tolerated) && tolerated.includes(key)));
  if (unknown.length === 0) return null;
  const described = unknown.map((key) => {
    const [closest] = similarNames(key, known, 1);
    return closest === undefined ? `'${key}'` : `'${key}' — did you mean '${closest}'?`;
  });
  const listed = known.slice(0, MAX_KNOWN_LISTED).join(', ') + (known.length > MAX_KNOWN_LISTED ? ', …' : '');
  return rejection(
    doc,
    `${def.name} rejected: unknown param ${described.join('; unknown param ')} (known: ${known.length > 0 ? listed : 'none'}). Document unchanged.`,
    commandError('CMD_UNKNOWN_PARAM', invalidParamsFix(def.name, unknown), [], unknown),
  );
}

/** Log `message` with the error's stack and return its message for the agent-facing summary. */
function warnAndDescribe(message: string, error: unknown): string {
  console.warn(`[llull] ${message}`, error instanceof Error ? (error.stack ?? error.message) : error);
  return errorMessage(error);
}

export function corruptionReason(entity: unknown): string | null {
  if (containsNonFinite(entity)) return 'non-finite numbers (NaN/Infinity/undefined components)';
  if (hasMalformedPosition(entity)) return 'a malformed position (must be a 3-number [x, y, z])';
  return null;
}

/**
 * @failure params fail `paramsValidator` (zod schema) -> no-op naming the failing path
 * @failure run throws (warned with stack), id-like params equal an Object.prototype key
 * (would alias entity-bag lookups), or an affected or otherwise replaced entity contains NaN/Infinity/undefined components at any depth
 * or a non-Vec3 position -> no-op, affected:[], CMD_CORRUPT_RESULT
 * @failure the result adds, changes or removes an entity on a layer locked in the input document -> no-op, LAYER_LOCKED (unless annotations.layerManagement, ctx.replaying, or plugin-derived entities)
 * @failure a top-level param key the schema does not declare -> rejected: unknown param 'k' (closest declared key suggested), CMD_UNKNOWN_PARAM (unless annotations.metadataKeys: tolerated, stripped)
 * @invariant non-object params are coerced to {} so field destructuring cannot throw;
 * a 2-number `position` is padded to [x, y, 0]; free-text params are never rejected
 */
export function guardCommand(def: CommandDefinition<unknown>): CommandDefinition<unknown> {
  return {
    ...def,
    paramsSchema: describePositionContract(def.paramsSchema),
    run: (doc, params, ctx): CommandResult => checkedRun(def, doc, params, ctx),
  };
}

/** Validation + run + result checks of one guarded call (see `guardCommand`). */
function checkedRun(def: CommandDefinition<unknown>, doc: CadDocument, params: unknown, ctx: ExecutionContext): CommandResult {
  const safeParams = padPlanarPosition(typeof params === 'object' && params !== null ? params : {});
  if (hasPrototypeIdKey(safeParams))
    return rejection(
      doc,
      `${def.name} rejected: an id param is a reserved JavaScript property name (e.g. constructor, __proto__, toString). Use a different id.`,
      commandError('CMD_RESERVED_ID', 'Use an id that is not a JavaScript property name (constructor, __proto__, toString, …).'),
    );
  const protoPath = ownProtoKeyPath(safeParams);
  if (protoPath === TOO_DEEP)
    return rejection(
      doc,
      `${def.name} rejected: params nested too deeply (more than ${MAX_PARAM_DEPTH} levels). Document unchanged.`,
      commandError('CMD_INVALID_PARAMS', 'Flatten the params: no object or array may nest more than 64 levels deep.'),
    );
  if (protoPath !== null)
    return rejection(
      doc,
      `${def.name} rejected: params carry a "__proto__" key at ${protoPath || '(params)'}; validation would drop it silently. Use a different key.`,
      commandError('CMD_RESERVED_ID', 'Remove the "__proto__" key from the params.', [], [protoPath || '(params)']),
    );
  const unknownKeys = unknownParamsRejection(def, doc, safeParams);
  if (unknownKeys !== null) return unknownKeys;
  let parsedParams: unknown = safeParams;
  if (def.paramsValidator) {
    let checked: ReturnType<typeof def.paramsValidator.safeParse>;
    try {
      checked = def.paramsValidator.safeParse(safeParams, { reportInput: true });
    } catch (error) {
      const reason = warnAndDescribe(`command '${def.name}' params validation threw:`, error);
      return rejection(
        doc,
        `${def.name} rejected: invalid params — ${reason}`,
        commandError('CMD_INVALID_PARAMS', invalidParamsFix(def.name, ['(params)'])),
      );
    }
    if (!checked.success)
      return rejection(
        doc,
        `${def.name} rejected: invalid params — ${formatIssues(checked.error)}. Document unchanged.`,
        commandError('CMD_INVALID_PARAMS', invalidParamsFix(def.name, issuePaths(checked.error)), [], issuePaths(checked.error)),
      );
    parsedParams = checked.data;
  }
  let result: CommandResult;
  try {
    result = def.run(doc, parsedParams, ctx);
  } catch (error) {
    const reason = warnAndDescribe(`command '${def.name}' threw:`, error);
    return rejection(
      doc,
      `${def.name} failed: ${reason}; document unchanged.`,
      commandError('CMD_THREW', 'An internal error; simplify the input or report the summary as a bug.'),
    );
  }
  const violation = derivationViolation(activeGuards(), def.name, doc, result.document, { replaying: ctx?.replaying === true });
  if (violation !== null)
    return rejection(
      doc,
      violation.summary,
      violation.error ??
        commandError('CMD_DERIVED_GEOMETRY', 'Edit the domain object that derives this geometry instead of the derived entities.'),
    );
  const locked = layerLockViolation(def, doc, result.document, ctx);
  if (locked !== null) return rejection(doc, locked.summary, locked.error);
  if (result.document !== doc) {
    for (const id of checkedEntityIds(doc, result)) {
      const reason = corruptionReason(result.document.entities[id]);
      if (reason !== null)
        return rejection(
          doc,
          `${def.name} rejected: result for ${id} contains ${reason}. Document unchanged.`,
          commandError('CMD_CORRUPT_RESULT', 'Check the numeric params (sizes, positions) for extreme or degenerate values.', [id]),
        );
    }
  }
  return result;
}
