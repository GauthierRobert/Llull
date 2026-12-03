/**
 * The logic of `assign_plant_object` (plant 08 DAT §4, §5.2, §5.3): class, hierarchy and target resolution, typed properties with model seeds,
 * the tag (generated from the fields, typed and parsed back, or the next free sequence), uniqueness in the scope, write-back into the model.
 */

import { nextId } from '@lib/id';
import type { CadDocument } from '@core/model/types';
import type { ExecutionContext } from '@core/commands/types';
import { concreteDescendants, resolveClass, type ResolvedClass } from '../classes';
import { resolveNode, scopeKey } from '../hierarchy';
import { isProcessLine } from '../lines';
import {
  getPlantData,
  rewrittenObjectIds,
  withPlantData,
  type PlantDataModel,
  type PlantObject,
  type PlantObjectTarget,
  targetKey,
  type PlantValue,
  type PropertyDefinition,
  type ValueProvenance,
  own,
} from '../model';
import { envOf, fieldValue, formatParts, generateFor, matchTag, nextSequence, type TagEnv } from '../objectTag';
import { coerceValue, type PlantValueInput } from '../properties';
import { NO_SELECT_LISTS, type SelectLists } from '../selectLists';
import { elementOf, foreignTagHolders, foreignTags, resolveTarget, type PlantObjectProvider, type ProviderElement } from '../providers';
import { collidingHolders, collidingTags, extendRegistry, idsWithTag, objectRegistry, type ScopeInfo } from '../registry';
import { fieldNames, normaliseTag, sequenceField, type TagPart } from '../tagFormat';
import { failure, type Outcome } from './params';

export interface AssignInput {
  readonly target: string | { readonly provider: string; readonly id: string };
  readonly className: string;
  readonly hierarchy: string;
  readonly tagFields?: Readonly<Record<string, PlantValue>> | undefined;
  readonly tag?: string | undefined;
  readonly nextSequence?: boolean | undefined;
  readonly properties?: Readonly<Record<string, PlantValueInput>> | undefined;
  readonly provenance?: Readonly<Record<string, ValueProvenance>> | undefined;
  readonly line?: string | undefined;
}

export interface Assigned {
  readonly document: CadDocument;
  readonly object: PlantObject;
  readonly scope: string;
  readonly seeded: readonly string[];
  readonly tagWritten: boolean;
  /** The tag belonged to an orphan (its model object was deleted): that plant object now stands for the new target. */
  readonly rebound: boolean;
  readonly affected: readonly string[];
}

const definitionOf = (resolved: ResolvedClass, name: string): PropertyDefinition | undefined =>
  resolved.properties.find((candidate) => candidate.name === name);

/** The process line object `reference` (id or tag) names, or a refusal. */
export function lineObjectOf(data: PlantDataModel, reference: string): Outcome<{ readonly line: PlantObject }> {
  const byId = own(data.objects, reference);
  const candidates = byId === undefined ? idsWithTag(objectRegistry(data), reference).flatMap((id) => data.objects[id] ?? []) : [byId];
  const lines = candidates.filter((object) => isProcessLine(data, object));
  if (lines.length === 1) return { ok: true, line: lines[0] as PlantObject };
  return failure(
    'DAT_OBJECT_UNKNOWN',
    lines.length === 0
      ? `no process line object "${reference}"`
      : `"${reference}" names ${lines.length} line objects (${lines.map((line) => line.id).join(', ')}): pass the id`,
    ['line'],
    lines.map((line) => line.id),
  );
}

interface Values {
  readonly properties: Record<string, PlantValue>;
  readonly tagFields: Record<string, PlantValue>;
  readonly provenance: Record<string, ValueProvenance>;
  readonly seeded: string[];
}

/** Typed properties and tag fields from the caller, with the model object's facts as defaults for what the class or format knows. */
function collectValues(
  input: AssignInput,
  resolved: ResolvedClass,
  parts: readonly TagPart[] | null,
  seeds: Readonly<Record<string, PlantValueInput>>,
  seedRef: string,
  lists: SelectLists | undefined,
): Outcome<{ readonly values: Values }> {
  const values: Values = { properties: {}, tagFields: {}, provenance: {}, seeded: [] };
  const formatFields = parts === null ? [] : fieldNames(parts);
  const given = new Set<string>();
  const store = (name: string, value: PlantValueInput, path: string): Outcome<never> | null => {
    const definition = definitionOf(resolved, name);
    if (definition === undefined) return failure('DAT_PROPERTY_UNKNOWN', `${resolved.name} has no property "${name}"`, [path]);
    if (definition.readOnly === true) return failure('DAT_PROPERTY_READONLY', `${name} is read-only`, [path]);
    const coerced = coerceValue(definition, value, lists);
    if (!coerced.ok) return failure(coerced.code, coerced.message, [path]);
    values.properties[name] = coerced.value;
    return null;
  };
  for (const [name, value] of Object.entries(input.properties ?? {})) {
    const refused = store(name, value, `properties.${name}`);
    if (refused !== null) return refused;
    given.add(name);
  }
  for (const [name, value] of Object.entries(input.tagFields ?? {})) {
    if (given.has(name)) continue;
    if (definitionOf(resolved, name) === undefined) values.tagFields[name] = value;
    else {
      const refused = store(name, value, `tagFields.${name}`);
      if (refused !== null) return refused;
    }
    given.add(name);
  }
  for (const [name, value] of Object.entries(seeds)) {
    if (given.has(name) || (input.tag !== undefined && formatFields.includes(name))) continue;
    if (definitionOf(resolved, name) !== undefined) {
      if (store(name, value, name) !== null) continue;
    } else if (formatFields.includes(name) && typeof value !== 'object') values.tagFields[name] = value;
    else continue;
    values.seeded.push(name);
    values.provenance[name] = { source: 'default', ref: seedRef };
  }
  for (const [name, provenance] of Object.entries(input.provenance ?? {})) {
    if (definitionOf(resolved, name) === undefined)
      return failure('DAT_PROPERTY_UNKNOWN', `provenance names "${name}", which ${resolved.name} does not define`, [`provenance.${name}`]);
    values.provenance[name] = provenance;
  }
  return { ok: true, values };
}

/** Tags a new tag must differ from: those held in a colliding scope, and the unique tag fields of model objects no plant object stands for. */
function tagsInUse(doc: CadDocument, data: PlantDataModel, scope: ScopeInfo): string[] {
  return [...collidingTags(data, objectRegistry(data), scope), ...foreignTags(doc)];
}

/** The tag and the fields it added to the caller's: a field of the class is a property, any other a tag field. */
interface Tagged {
  readonly tag: string;
  readonly added: Readonly<Record<string, PlantValue>>;
}

/** The value a text captured from a typed tag stands for. */
function capturedValue(definition: PropertyDefinition | undefined, parts: readonly TagPart[], name: string, text: string): PlantValue {
  if (definition === undefined)
    return parts.some((part) => part.kind === 'field' && part.name === name && part.width !== undefined) ? Number(text) : text;
  if (definition.type === 'text' || definition.type === 'enum') return text;
  return definition.type === 'boolean' ? text === 'true' : Number(text);
}

function typedTag(env: TagEnv, parts: readonly TagPart[], explicit: string): Outcome<{ readonly tagged: Tagged }> {
  const matched = matchTag(env, explicit);
  if (!matched.ok) return failure('DAT_TAG_FORMAT', matched.message, ['tag']);
  const added: Record<string, PlantValue> = {};
  for (const [name, text] of Object.entries(matched.fields)) {
    if (fieldValue(env, name) !== undefined) continue;
    const definition = definitionOf(env.resolved, name);
    const value = capturedValue(definition, parts, name, text);
    const coerced = definition === undefined ? { ok: true as const, value } : coerceValue(definition, value);
    if (!coerced.ok) return failure('DAT_TAG_FORMAT', `"${explicit}": ${coerced.message}`, ['tag']);
    added[name] = coerced.value;
  }
  const again = generateFor({ ...env, values: { ...env.values, ...added } }, parts);
  if (!again.ok || again.tag !== explicit)
    return failure('DAT_TAG_FORMAT', `"${explicit}" is not the canonical form of its fields (${again.ok ? again.tag : again.message})`, [
      'tag',
    ]);
  return { ok: true, tagged: { tag: explicit, added } };
}

function resolveTag(
  doc: CadDocument,
  data: PlantDataModel,
  input: AssignInput,
  parts: readonly TagPart[] | null,
  env: TagEnv,
  scope: ScopeInfo,
  explicit: string | undefined,
): Outcome<{ readonly tagged: Tagged }> {
  if (parts === null) {
    if (explicit === undefined) return failure('DAT_TAG_FORMAT', `class ${env.resolved.name} has no tag format: pass tag`, ['tag']);
    return { ok: true, tagged: { tag: explicit, added: {} } };
  }
  if (explicit !== undefined) return typedTag(env, parts, explicit);
  const added: Record<string, PlantValue> = {};
  if (input.nextSequence === true) {
    const counter = sequenceField(parts);
    if (counter !== undefined && env.values[counter.name] !== undefined)
      return failure('DAT_PARAM_INVALID', `nextSequence: true and ${counter.name} both given: send one`, ['nextSequence']);
    const next = nextSequence(env, tagsInUse(doc, data, scope));
    if (!next.ok) return failure(next.code, next.message, ['nextSequence']);
    added[next.field] = next.sequence;
  }
  const generated = generateFor({ ...env, values: { ...env.values, ...added } }, parts);
  if (!generated.ok) return failure(generated.code, generated.message, [`tagFields.${generated.field}`]);
  return { ok: true, tagged: { tag: generated.tag, added } };
}

/** The tag a new object with these fields would get at the next free sequence number, or undefined (no sequence in the format). */
function freeTagNear(
  doc: CadDocument,
  data: PlantDataModel,
  env: TagEnv,
  parts: readonly TagPart[] | null,
  scope: ScopeInfo,
): string | undefined {
  const next = parts === null ? null : nextSequence(env, tagsInUse(doc, data, scope));
  if (parts === null || next === null || !next.ok) return undefined;
  const generated = generateFor({ ...env, values: { ...env.values, [next.field]: next.sequence } }, parts);
  return generated.ok ? generated.tag : undefined;
}

/** The plant object `id` when it is an orphan (its model object is gone) of class `className`: a re-modelled object takes it over. */
function orphanOf(doc: CadDocument, data: PlantDataModel, id: string, className: string): PlantObject | undefined {
  const object = data.objects[id];
  return object !== undefined &&
    object.className === className &&
    object.target.kind !== 'reserved' &&
    elementOf(doc, object.target) === null
    ? object
    : undefined;
}

interface Bound {
  readonly target: PlantObjectTarget;
  readonly provider: PlantObjectProvider | undefined;
  readonly element: ProviderElement | undefined;
}

/** The model object (and its provider) the plant object stands for, or the reserved placeholder; a target already tagged is refused. */
function bindTarget(doc: CadDocument, data: PlantDataModel, input: AssignInput): Outcome<{ readonly bound: Bound }> {
  if (input.target === 'reserved') return { ok: true, bound: { target: { kind: 'reserved' }, provider: undefined, element: undefined } };
  const found = resolveTarget(doc, input.target);
  if (!found.ok) return failure('DAT_TARGET_UNKNOWN', found.message, ['target']);
  const { target, provider, element } = found;
  const twinId = objectRegistry(data).byTarget.get(targetKey(target) as string);
  const twin = twinId === undefined ? undefined : data.objects[twinId];
  if (twin !== undefined)
    return failure('DAT_TARGET_ALREADY_TAGGED', `${element.label} already is ${twin.tag} (${twin.id})`, ['target'], [twin.id]);
  return { ok: true, bound: { target, provider, element } };
}

/** The tag the caller typed (normalised), or the one adopted from a model object whose provider cannot rename it. */
function explicitTagOf(input: AssignInput, bound: Bound): Outcome<{ readonly explicit: string | undefined }> {
  const { provider, element } = bound;
  let explicit = input.tag === undefined ? undefined : normaliseTag(input.tag);
  if (explicit === '') return failure('DAT_TAG_FORMAT', 'tag is empty', ['tag']);
  if (provider !== undefined && element !== undefined && provider.writeTags === undefined) {
    if (explicit !== undefined && element.tag !== explicit)
      return failure(
        'DAT_TARGET_TAG_READONLY',
        `${element.label} carries the tag ${element.tag ?? '(none)'} and its provider cannot rename it`,
        ['tag'],
      );
    if (explicit === undefined && element.tag === undefined)
      return failure('DAT_TARGET_TAG_READONLY', `${element.label} has no tag to adopt and its provider cannot rename it`, ['target']);
    explicit ??= element.tag === undefined ? undefined : normaliseTag(element.tag);
  }
  return { ok: true, explicit };
}

interface Claim {
  readonly doc: CadDocument;
  readonly data: PlantDataModel;
  readonly bound: Bound;
  readonly tag: string;
  readonly withAdded: TagEnv;
  readonly parts: readonly TagPart[] | null;
  readonly scope: ScopeInfo;
  readonly className: string;
}

/** The orphan the tag re-binds (undefined for a fresh object), or a refusal when the tag is invalid for the provider or held elsewhere. */
function claimTag(claim: Claim): Outcome<{ readonly orphan: PlantObject | undefined }> {
  const { doc, data, bound, tag, scope } = claim;
  const { provider, element } = bound;
  if (provider?.writeTags !== undefined && element !== undefined && element.tag !== tag) {
    const problem = provider.tagProblem?.(doc, element.id, tag) ?? null;
    if (problem !== null) return failure('DAT_TAG_FORMAT', `tag ${tag} for ${element.label}: ${problem}`, ['tag']);
  }
  const holders = collidingHolders(data, objectRegistry(data), scope, tag);
  const modelHolders = foreignTagHolders(doc, tag).filter(
    (holder) => !(element !== undefined && holder.element.id === element.id && holder.provider === provider?.id),
  );
  const orphan = holders.length === 1 && modelHolders.length === 0 ? orphanOf(doc, data, holders[0] as string, claim.className) : undefined;
  if ((holders.length > 0 && orphan === undefined) || modelHolders.length > 0) {
    const free = freeTagNear(doc, data, claim.withAdded, claim.parts, scope);
    const ids = [...holders, ...modelHolders.map((holder) => holder.element.id)];
    return failure(
      'DAT_TAG_DUPLICATE',
      `tag ${tag} is already held by ${ids.join(', ')}${free === undefined ? '' : `; the next free tag is ${free}`}`,
      ['tag'],
      ids,
      free === undefined ? undefined : { nextFreeTag: free },
    );
  }
  return { ok: true, orphan };
}

interface Draft {
  readonly resolved: ResolvedClass;
  readonly nodeId: string;
  readonly bound: Bound;
  readonly values: Values;
  readonly lineId: string | undefined;
  readonly tag: string;
  readonly added: Readonly<Record<string, PlantValue>>;
  readonly orphan: PlantObject | undefined;
}

/** The new plant object; a re-bound orphan keeps the values it had, so only what the caller sent overrides them. */
function newObject(draft: Draft, id: string): PlantObject {
  const { resolved, values, added, orphan, tag } = draft;
  const properties: Record<string, PlantValue> = { ...orphan?.properties, ...values.properties };
  const tagFields: Record<string, PlantValue> = { ...orphan?.tagFields, ...values.tagFields };
  const provenance = { ...orphan?.provenance, ...values.provenance };
  const lineLink = draft.lineId ?? orphan?.lineId;
  // A re-bound orphan keeps the values it had; only what the caller sent overrides them, not the defaults read from the new model object.
  for (const name of values.seeded)
    if (orphan !== undefined && name in orphan.properties) properties[name] = orphan.properties[name] as PlantValue;
  for (const [name, value] of Object.entries(added)) (definitionOf(resolved, name) === undefined ? tagFields : properties)[name] = value;
  return {
    id,
    className: resolved.name,
    hierarchyId: draft.nodeId,
    target: draft.bound.target,
    tagFields,
    tag,
    properties,
    ...(Object.keys(provenance).length === 0 ? {} : { provenance }),
    ...(lineLink === undefined ? {} : { lineId: lineLink }),
  };
}

/** The document with `object` stored (appended in place on a scratch record) and the registry extended for a fresh object. */
function storeObject(
  doc: CadDocument,
  data: PlantDataModel,
  object: PlantObject,
  fresh: boolean,
  scratch: boolean,
): { readonly next: CadDocument; readonly nextData: PlantDataModel } {
  const objects = scratch ? (data.objects as Record<string, PlantObject>) : { ...data.objects };
  objects[object.id] = object;
  const nextData: PlantDataModel = {
    ...data,
    objects,
    objectOrder: fresh && !scratch ? [...data.objectOrder, object.id] : data.objectOrder,
  };
  if (fresh) extendRegistry(data, nextData, object);
  if (fresh && scratch) (data.objectOrder as string[]).push(object.id);
  return { next: withPlantData(doc, nextData), nextData };
}

/**
 * @param scratch the caller owns `doc`'s plant data record (a private copy made for a batch): the new object is appended to its `objects`
 * and `objectOrder` in place instead of copying them, which keeps a bulk assign linear. Never set on a document that is returned unchanged.
 */
export function assignObject(
  doc: CadDocument,
  input: AssignInput,
  ctx: ExecutionContext | undefined,
  scratch = false,
): Outcome<{ readonly assigned: Assigned }> {
  const data = getPlantData(doc);
  const resolution = resolveClass(data, input.className);
  if (!resolution.ok) return failure(resolution.code, resolution.message, ['className']);
  const resolved = resolution.resolved;
  if (resolved.abstract)
    return failure('DAT_CLASS_ABSTRACT', `class ${resolved.name} is abstract`, ['className'], [], {
      concreteSubclasses: concreteDescendants(data, resolved.name).map((cls) => cls.name),
    });
  const node = resolveNode(data, input.hierarchy);
  if (node === null || node === 'ambiguous')
    return failure(
      'DAT_HIERARCHY_UNKNOWN',
      node === null
        ? `no hierarchy node "${input.hierarchy}"`
        : `the code "${input.hierarchy}" names several nodes: pass the path (S1/P1/U10)`,
      ['hierarchy'],
    );
  const binding = bindTarget(doc, data, input);
  if (!binding.ok) return binding;
  const { bound } = binding;
  const { provider, element } = bound;
  let lineId: string | undefined;
  if (input.line !== undefined) {
    const found = lineObjectOf(data, input.line);
    if (!found.ok) return found;
    lineId = found.line.id;
  }
  const parts = formatParts(resolved);
  const seeds = provider !== undefined && element !== undefined ? (provider.seeds?.(doc, element.id) ?? {}) : {};
  const collected = collectValues(
    input,
    resolved,
    parts,
    seeds,
    `model:${provider?.id ?? ''}:${element?.id ?? ''}`,
    data.selectLists ?? NO_SELECT_LISTS,
  );
  if (!collected.ok) return collected;
  const { values } = collected;
  const scope: ScopeInfo = { key: scopeKey(data, node.id, resolved.tagScope), kind: resolved.tagScope };
  const explicitTag = explicitTagOf(input, bound);
  if (!explicitTag.ok) return explicitTag;
  const env = envOf(data, resolved, { hierarchyId: node.id, tagFields: values.tagFields, properties: values.properties });
  const tagged = resolveTag(doc, data, input, parts, env, scope, explicitTag.explicit);
  if (!tagged.ok) return tagged;
  const { tag, added } = tagged.tagged;
  const withAdded: TagEnv = { ...env, values: { ...env.values, ...added } };
  const claimed = claimTag({ doc, data, bound, tag, withAdded, parts, scope, className: resolved.name });
  if (!claimed.ok) return claimed;
  const { orphan } = claimed;
  const object = newObject({ resolved, nodeId: node.id, bound, values, lineId, tag, added, orphan }, orphan?.id ?? nextId('plantobj'));
  const { next, nextData } = storeObject(doc, data, object, orphan === undefined, scratch);
  const rebound = orphan !== undefined;
  const id = object.id;
  if (provider?.writeTags === undefined || element === undefined || element.tag === tag)
    return {
      ok: true,
      assigned: { document: next, object, scope: scope.key, seeded: values.seeded, tagWritten: false, rebound, affected: [id] },
    };
  const written = provider.writeTags(next, [{ id: element.id, tag }], ctx);
  if (typeof written === 'string') return failure('DAT_TARGET_TAG_READONLY', `${element.label}: ${written}`, ['target']);
  return {
    ok: true,
    assigned: {
      document: written,
      object,
      scope: scope.key,
      seeded: values.seeded,
      tagWritten: true,
      rebound,
      affected: [id, element.id, ...rewrittenObjectIds(nextData, getPlantData(written))],
    },
  };
}
