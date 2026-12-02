/** Load-time checks shared by the systems slice validators: a record keyed by id and its order list agree. */

const RESERVED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** Both directions of a record + its order list: same ids, no duplicates, `id` equal to the key, no reserved keys. */
export function orderErrors(
  root: string,
  label: string,
  records: Readonly<Record<string, { readonly id: string }>>,
  order: readonly string[],
): string[] {
  const errors: string[] = [];
  const listed = new Set(order);
  if (listed.size !== order.length) errors.push(`${root}.${label}Order: duplicate ids`);
  for (const [key, record] of Object.entries(records)) {
    if (RESERVED_KEYS.has(key)) errors.push(`${root}.${label}s.${key}: reserved name`);
    if (record.id !== key) errors.push(`${root}.${label}s.${key}.id: ${record.id} differs from its key`);
    if (!listed.has(key)) errors.push(`${root}.${label}Order: ${key} is missing`);
  }
  for (const id of order) if (!Object.hasOwn(records, id)) errors.push(`${root}.${label}Order: ${id} is not a ${label}`);
  return errors;
}
