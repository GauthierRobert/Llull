/** Own-property lookup in an id-keyed record: a key such as `constructor` or `toString` (from a param or a loaded file) never resolves to an inherited member. */

export const own = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/** The records listed in `order` that exist, in order. */
export const ownValues = <T>(record: Readonly<Record<string, T>>, order: readonly string[]): T[] =>
  order.flatMap((id) => {
    const value = own(record, id);
    return value === undefined ? [] : [value];
  });
