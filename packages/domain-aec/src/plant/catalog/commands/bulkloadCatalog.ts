/** Row-level bulkload of a piping catalogue (S3P-REF-02): sizes carry flag A (add), M (modify) or D (delete) and are merged into the catalogue the document holds under the same id. */

import type { CadDocument } from '@core/model/types';
import { isRecord } from '@lib/isRecord';
import { getCatalogModel } from '../store';
import type { ComponentFamily, ComponentSize, PipingCatalog } from '../types';

export type Flag = 'A' | 'M' | 'D' | undefined;

/** The file with the `flag` of every size removed (the catalogue schema does not know it) and the flags by family and size index; a bad flag becomes a marker that bulkload rejects. */
export function withoutFlags(file: Record<string, unknown>): { file: Record<string, unknown>; flags: Array<Array<Flag | 'bad'>> } {
  const families = file['families'];
  if (!Array.isArray(families)) return { file, flags: [] };
  const flags: Array<Array<Flag | 'bad'>> = [];
  const cleaned = families.map((family: unknown) => {
    if (!isRecord(family) || !Array.isArray(family['sizes'])) {
      flags.push([]);
      return family;
    }
    const row: Array<Flag | 'bad'> = [];
    const sizes = family['sizes'].map((size: unknown) => {
      if (!isRecord(size)) {
        row.push(undefined);
        return size;
      }
      const { flag, ...rest } = size;
      row.push(flag === undefined ? undefined : flag === 'A' || flag === 'M' || flag === 'D' ? flag : 'bad');
      return rest;
    });
    flags.push(row);
    return { ...family, sizes };
  });
  return { file: { ...file, families: cleaned }, flags };
}

const keyOf = (size: ComponentSize): string =>
  JSON.stringify([size.size, size.smallSize ?? null, size.schedule ?? null, size.class ?? null, size.pn ?? null, size.facing ?? null]);

export type Bulkloaded =
  | { readonly catalog: PipingCatalog; readonly counts: { added: number; modified: number; deleted: number } }
  | { readonly rejected: ReadonlyArray<{ path: string; message: string }> };

/** `incoming` (its sizes flagged by `flags`) merged into the catalogue of the same id in `doc`. */
export function bulkloadCatalog(doc: CadDocument, incoming: PipingCatalog, flags: ReadonlyArray<ReadonlyArray<Flag | 'bad'>>): Bulkloaded {
  const model = getCatalogModel(doc);
  const existing = Object.hasOwn(model.catalogs, incoming.id) ? model.catalogs[incoming.id] : undefined;
  const rejected: Array<{ path: string; message: string }> = [];
  const counts = { added: 0, modified: 0, deleted: 0 };
  const families = new Map<string, ComponentFamily>((existing?.families ?? []).map((family) => [family.id, family]));
  incoming.families.forEach((family, f) => {
    const sizes = new Map<string, ComponentSize>((families.get(family.id)?.sizes ?? []).map((size) => [keyOf(size), size]));
    family.sizes.forEach((size, s) => {
      const flag = flags[f]?.[s];
      const path = `families[${f}].sizes[${s}]`;
      const key = keyOf(size);
      const known = sizes.has(key);
      if (flag === 'bad') rejected.push({ path: `${path}.flag`, message: 'the flag must be A, M or D' });
      else if (flag === 'D') {
        if (!known) rejected.push({ path, message: 'D: no such size' });
        else {
          sizes.delete(key);
          counts.deleted += 1;
        }
      } else if (flag === 'A' && known) rejected.push({ path, message: 'A: the size exists (use M, or no flag)' });
      else if (flag === 'M' && !known) rejected.push({ path, message: 'M: no such size (use A, or no flag)' });
      else {
        sizes.set(key, size);
        if (known) counts.modified += 1;
        else counts.added += 1;
      }
    });
    families.set(family.id, { ...family, sizes: [...sizes.values()] });
  });
  if (rejected.length > 0) return { rejected };
  // a family whose every size was deleted is dropped (an empty family cannot be imported again)
  return { catalog: { ...incoming, families: [...families.values()].filter((family) => family.sizes.length > 0) }, counts };
}
