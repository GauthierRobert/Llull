/**
 * Instance arrays in generated code (export_code): every member becomes a placed instance of its component on a scratch document, lowered like any
 * `insert_instance` (one solid per child, placed by position / rotation / scale), so each emitter writes per-member placements. Nothing is stored.
 * @invariant a document with more than MAX_CODE_ARRAY_MEMBERS array members gets none of them (a note says so): a script of that size is not editable
 */

import { decodedTransforms, memberAsInstance } from '../geometry/instanceArrays';
import { liveMemberCount } from '../model/instanceArray';
import type { CadDocument, Entity } from '../model/types';

/** Most members of all arrays one generated script places (each is a few lines per solid of the component). */
const MAX_CODE_ARRAY_MEMBERS = 2_000;

/** Array members `withArrayMembers` leaves out for being over the limit: every member when the total is over it (a script cannot hold them), else 0. */
export function omittedArrayMembers(doc: CadDocument): number {
  const total = Object.values(doc.instanceArrays ?? {}).reduce((sum, array) => sum + liveMemberCount(array), 0);
  return total > MAX_CODE_ARRAY_MEMBERS ? total : 0;
}

/** Members of arrays whose transform table cannot be decoded: no export can place them, and they never reroute a STEP to the kernel. */
export function undecodableArrayMembers(doc: CadDocument): number {
  return Object.values(doc.instanceArrays ?? {}).reduce(
    (sum, array) => sum + (decodedTransforms(array) === null ? liveMemberCount(array) : 0),
    0,
  );
}

/** `doc` with the members of its instance arrays added as instances (appended to `order`), their ids, and a note when arrays were left out. */
export function withArrayMembers(doc: CadDocument): {
  doc: CadDocument;
  ids: string[];
  entities: Record<string, Entity>;
  note: string | null;
} {
  const arrays = Object.values(doc.instanceArrays ?? {});
  const total = arrays.reduce((sum, array) => sum + liveMemberCount(array), 0);
  if (arrays.length === 0) return { doc, ids: [], entities: {}, note: null };
  if (total > MAX_CODE_ARRAY_MEMBERS)
    return {
      doc,
      ids: [],
      entities: {},
      note: `${arrays.length} instance ${arrays.length === 1 ? 'array' : 'arrays'} (${total} members) not exported to code: over the limit of ${MAX_CODE_ARRAY_MEMBERS} members (a script placing each one by hand is not editable); detach or split the array, or use export_step_ap242 (up to 10,000 members) / export_gltf instancing "gpu" / export_usd.`,
    };
  const entities: Record<string, Entity> = {};
  for (const array of arrays)
    for (let index = 0; index < array.count; index++) {
      const member = memberAsInstance(array, index);
      if (member !== null) entities[member.id] = member;
    }
  const ids = Object.keys(entities);
  const skipped = total - ids.length;
  return {
    doc: { ...doc, entities: { ...doc.entities, ...entities }, order: [...doc.order, ...ids] },
    ids,
    entities,
    note:
      `${arrays.length} instance ${arrays.length === 1 ? 'array' : 'arrays'} (${ids.length} members) written as per-member placements.` +
      (skipped > 0 ? ` ${skipped} member(s) skipped: undecodable transform table.` : ''),
  };
}
