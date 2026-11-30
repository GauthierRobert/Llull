/**
 * Instance arrays in the export commands (VIS1 next step 5): the members an export covers, as `InstanceEntity` records appended to a scratch document,
 * so every exporter reads them like any placed instance (full-resolution assets, exact re-tessellation, per-body naming). Nothing is stored.
 * @invariant the member of `<arrayId>#<i>` is the same placed body as `memberAsInstance` / the viewport draws; an array whose table is undecodable is skipped, counted
 * @invariant display-mesh: the prototype triangles are only counted for the budget (full-resolution assets, withFullResolution); the exporters write the geometry
 * @invariant members are counted from the request (no index list is built before the budget); a gpu bucket counts once per component child
 * @invariant a selection whose expansion exceeds MAX_ARRAY_EXPORT_TRIANGLES or MAX_GLTF_INSTANCES is refused BEFORE any member is built (the prototype is tessellated once)
 */

import type { CommandResult } from '../types';
import { codedRejection } from '../noop';
import { MAX_GLTF_INSTANCES, MAX_IMPORT_BODIES, MAX_IMPORT_TRIANGLES } from '../limits';
import { entityToTriangles, withFullResolution } from '../../geometry/entityTriangles';
import type { MeshAssetPort } from '../../geometry/mesh/assets';
import type { InstanceArray } from '../../model/instanceArray';
import { instanceMemberId, liveMemberCount, parseInstanceMemberId } from '../../model/instanceArray';
import type { CadDocument, Entity } from '../../model/types';
import { arrayPrototypeInstance, decodedTransforms, isLiveMember, memberAsInstance, omittedMembers } from '../../geometry/instanceArrays';

/** Most triangles one export of expanded instance-array members may write (the import ceiling: a file this command writes can be read back). */
export const MAX_ARRAY_EXPORT_TRIANGLES = MAX_IMPORT_TRIANGLES;

export interface ArrayExpansion {
  /** `doc` with the covered members appended to `entities` and `order` (the same document when nothing was added). */
  readonly doc: CadDocument;
  /** The `entityIds` to hand the exporter: undefined stays undefined (whole document), else the ids with array / member references replaced by member ids. */
  readonly entityIds: string[] | undefined;
  readonly arrayCount: number;
  readonly memberCount: number;
  /** Arrays left out because their transform table cannot be decoded. */
  readonly skippedArrays: number;
  /** The covered members of the arrays `exclude` took out of the expansion (the caller draws them itself). */
  readonly excluded: ReadonlyMap<InstanceArray, MemberSelection>;
}

/** One requested id: left to the exporter, or an instance-array reference (a whole array, or one member of it). */
type Request = { readonly pass: string } | { readonly array: InstanceArray; readonly index: number | null };

/** Resolves each requested id; with nothing requested, every array (whole). */
function resolveRequests(doc: CadDocument, requested: readonly string[]): Request[] {
  const arrays = doc.instanceArrays ?? {};
  return requested.map((id): Request => {
    if (Object.hasOwn(doc.entities, id)) return { pass: id };
    if (Object.hasOwn(arrays, id)) return { array: arrays[id] as InstanceArray, index: null };
    const member = parseInstanceMemberId(id);
    const array = member !== null && Object.hasOwn(arrays, member.arrayId) ? arrays[member.arrayId] : undefined;
    return member !== null && array !== undefined && isLiveMember(array, member.index) ? { array, index: member.index } : { pass: id };
  });
}

/** Triangles of one member of `array` (full-resolution assets), the prototype every member repeats. */
function prototypeTriangles(doc: CadDocument, array: InstanceArray, assets: MeshAssetPort | null | undefined): number {
  const first = arrayPrototypeInstance(array);
  if (first === null) return 0;
  const scratch = withFullResolution({ ...doc, entities: { ...doc.entities, [first.id]: first } }, [first.id], assets);
  return entityToTriangles(first, scratch).length;
}

/** What an export may expand: members, and triangles written (Infinity for an exact B-rep export, which writes placements, not triangles). */
export interface ArrayBudget {
  readonly members: number;
  readonly triangles: number;
}

/** An exact B-rep export (STEP / IGES) writes one placement or solid per member, not triangles: the body ceiling of an import, so what is written can be read back. */
export const EXACT_ARRAY_BUDGET: ArrayBudget = { members: MAX_IMPORT_BODIES, triangles: Infinity };

const MESH_BUDGET: ArrayBudget = { members: MAX_GLTF_INSTANCES, triangles: MAX_ARRAY_EXPORT_TRIANGLES };

/** Coded refusal when `members` / `triangles` exceed `budget` (null when within it). */
export function arrayBudgetRefusal(
  doc: CadDocument,
  command: string,
  members: number,
  triangles: number,
  ids: readonly string[],
  budget: ArrayBudget = MESH_BUDGET,
): CommandResult | null {
  const over =
    members > budget.members
      ? `${members} instance-array members exceed the limit of ${budget.members}`
      : triangles > budget.triangles
        ? `${members} instance-array members would write ${triangles} triangles, over the limit of ${budget.triangles}`
        : null;
  if (over === null) return null;
  return codedRejection(
    doc,
    command,
    'EXPORT_ARRAY_BUDGET',
    over,
    'export a subset: entityIds may list array ids or member references "<arrayId>#<i>"' +
      (budget.triangles === Infinity ? '' : '; export_gltf with instancing "gpu" writes an array as one instanced node'),
    ids,
    ['entityIds'],
    { members, triangles },
  );
}

/** The members of one array an export covers: how many (known without listing them) and their indices in order. */
export interface MemberSelection {
  readonly size: number;
  indices(): Iterable<number>;
}

function* allIndices(array: InstanceArray): Generator<number> {
  const omitted = omittedMembers(array);
  for (let i = 0; i < array.count; i++) if (!omitted.has(i)) yield i;
}

/** The members an export of `requested` covers: the selection per decodable array, the arrays left out for an undecodable table, and the resolved requests. */
export function coveredMembers(
  doc: CadDocument,
  requested: readonly string[] | undefined,
): { wanted: Map<InstanceArray, MemberSelection>; skipped: Set<InstanceArray>; requests: Request[] } {
  const requests: Request[] =
    requested !== undefined && requested.length > 0
      ? resolveRequests(doc, requested)
      : Object.values(doc.instanceArrays ?? {}).map((array) => ({ array, index: null }));
  /** Per usable array: the whole array, or the distinct member indices asked for (no index list is built for a whole array). */
  const picked = new Map<InstanceArray, { all: boolean; indices: Set<number> }>();
  const skipped = new Set<InstanceArray>();
  for (const request of requests) {
    if (!('array' in request)) continue;
    if (decodedTransforms(request.array) === null) {
      skipped.add(request.array);
      continue;
    }
    const entry = picked.get(request.array) ?? { all: false, indices: new Set<number>() };
    picked.set(request.array, entry);
    if (request.index === null) entry.all = true;
    else entry.indices.add(request.index);
  }
  const wanted = new Map<InstanceArray, MemberSelection>();
  for (const [array, { all, indices }] of picked)
    wanted.set(
      array,
      all ? { size: liveMemberCount(array), indices: () => allIndices(array) } : { size: indices.size, indices: () => indices },
    );
  return { wanted, skipped, requests };
}

/**
 * The arrays an export covers, expanded into member entities on a scratch document (see the file header). `exclude` leaves arrays out (the caller draws them
 * itself; they come back in `excluded`) and each of their members counts `excludedWeight` times against the member budget (instances written).
 * Returns a refusal when the expansion is over budget; the document is returned as is when there is nothing to expand.
 */
export function expandInstanceArrays(
  doc: CadDocument,
  requested: readonly string[] | undefined,
  command: string,
  assets: MeshAssetPort | null | undefined,
  {
    exclude = () => false,
    excludedWeight = () => 1,
    budget = MESH_BUDGET,
  }: { exclude?: (array: InstanceArray) => boolean; excludedWeight?: (array: InstanceArray) => number; budget?: ArrayBudget } = {},
): ArrayExpansion | CommandResult {
  const explicit = requested !== undefined && requested.length > 0;
  const none: ArrayExpansion = {
    doc,
    entityIds: requested === undefined ? undefined : [...requested],
    arrayCount: 0,
    memberCount: 0,
    skippedArrays: 0,
    excluded: new Map(),
  };
  if (doc.instanceArrays === undefined || Object.keys(doc.instanceArrays).length === 0) return none;
  const { wanted, skipped, requests } = coveredMembers(doc, requested);
  const excluded = new Map<InstanceArray, MemberSelection>();
  for (const [array, selection] of [...wanted]) {
    if (!exclude(array)) continue;
    wanted.delete(array);
    excluded.set(array, selection);
  }
  const expandedMembers = [...wanted.values()].reduce((sum, selection) => sum + selection.size, 0);
  const members = [...excluded].reduce((sum, [array, selection]) => sum + selection.size * excludedWeight(array), expandedMembers);
  const triangles =
    budget.triangles === Infinity
      ? 0
      : [...wanted].reduce((sum, [array, selection]) => sum + selection.size * prototypeTriangles(doc, array, assets), 0);
  const refusal = arrayBudgetRefusal(
    doc,
    command,
    members,
    triangles,
    [...wanted.keys(), ...excluded.keys()].map((array) => array.id),
    budget,
  );
  if (refusal !== null) return refusal;
  const entities: Record<string, Entity> = { ...doc.entities };
  const added: string[] = [];
  for (const [array, selection] of wanted)
    for (const index of selection.indices()) {
      const member = memberAsInstance(array, index);
      if (member === null) continue;
      entities[member.id] = member;
      added.push(member.id);
    }
  const listed = explicit
    ? requests.flatMap((request): string[] => {
        if ('pass' in request) return [request.pass];
        if (!wanted.has(request.array)) return [];
        return request.index === null
          ? [...allIndices(request.array)].map((i) => instanceMemberId(request.array.id, i))
          : [instanceMemberId(request.array.id, request.index)];
      })
    : undefined;
  const entityIds = listed === undefined ? undefined : [...new Set(listed)];
  const expanded = added.length === 0 ? doc : { ...doc, entities, order: [...doc.order, ...added] };
  return {
    // an explicit selection that resolves to nothing must not turn into "everything" (an empty id list means all)
    doc: entityIds?.length === 0 ? { ...expanded, order: [] } : expanded,
    entityIds: entityIds?.length === 0 ? undefined : entityIds,
    arrayCount: wanted.size,
    memberCount: added.length,
    skippedArrays: skipped.size,
    excluded,
  };
}

/** " 3 instance arrays (12 members) expanded into the export." — '' when none. */
export function arrayExportNote(expansion: ArrayExpansion): string {
  const skipped = expansion.skippedArrays > 0 ? ` ${expansion.skippedArrays} instance array(s) skipped: undecodable transform table.` : '';
  const covered =
    expansion.arrayCount === 0
      ? ''
      : ` ${expansion.arrayCount} instance ${expansion.arrayCount === 1 ? 'array' : 'arrays'} (${expansion.memberCount} members) expanded into the export.`;
  return covered + skipped;
}

export function isExpansion(value: ArrayExpansion | CommandResult): value is ArrayExpansion {
  return 'memberCount' in value;
}

/** `ids` for a summary: all of them up to MAX_LISTED_IDS, else the first ones and the rest as a count (an array can name thousands of members). */
export function listedIds(ids: readonly string[]): string {
  return ids.length <= MAX_LISTED_IDS
    ? ids.join(', ')
    : `${ids.slice(0, MAX_LISTED_IDS).join(', ')} (+${ids.length - MAX_LISTED_IDS} more)`;
}

const MAX_LISTED_IDS = 20;
