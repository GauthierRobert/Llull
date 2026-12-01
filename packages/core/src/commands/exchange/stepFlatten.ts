/** The product tree of a STEP read flattened to world-placed solids (tessellate_step): one entry per solid per occurrence path, like the file's assembly. */

import type { ImportedExchange } from '../../geometry/kernelExchange';
import type { ImportedShapes } from '../../geometry/kernelPorts';

/** Row-major 3x4 placement in millimetres. */
export type Matrix34 = readonly number[];

export interface PlacedSolid {
  /** Index into the read's `solids`. */
  readonly solid: number;
  readonly matrix: Matrix34;
  readonly name?: string;
  readonly color?: string;
}

const IDENTITY: Matrix34 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
/** The kernel reader refuses deeper trees; a cyclic tree is refused here before it recurses. */
const MAX_DEPTH = 64;

const at = (matrix: Matrix34, index: number): number => matrix[index] ?? 0;

/** `outer · inner` of two rigid 3x4 placements. */
export function compose(outer: Matrix34, inner: Matrix34): Matrix34 {
  const result: number[] = [];
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 4; column++) {
      let value = column === 3 ? at(outer, row * 4 + 3) : 0;
      for (let k = 0; k < 3; k++) value += at(outer, row * 4 + k) * at(inner, k * 4 + column);
      result.push(value);
    }
  }
  return result;
}

/** Determinant of the linear part (negative = a mirror, which reverses triangle winding). */
export function determinant(matrix: Matrix34): number {
  const m = (index: number): number => at(matrix, index);
  return m(0) * (m(5) * m(10) - m(6) * m(9)) - m(1) * (m(4) * m(10) - m(6) * m(8)) + m(2) * (m(4) * m(9) - m(5) * m(8));
}

const nonEmpty = (value: string | undefined): string | undefined => (value === undefined || value === '' ? undefined : value);

type Occurrence = ImportedExchange['occurrences'][number];
type FlattenRefusal = 'cyclic' | 'too_deep' | 'too_many';

/**
 * The occurrences under each product that lead to at least one solid (memoized, so a shared sub-assembly is judged once and an empty subtree is
 * never walked), or the refusal: 'cyclic' when a product contains itself, 'too_deep' past 64 levels.
 */
function productiveChildren(tree: ImportedExchange): Map<number, Occurrence[]> | FlattenRefusal {
  const children = new Map<number, Occurrence[]>();
  for (const use of tree.occurrences) {
    const list = children.get(use.parent);
    if (list === undefined) children.set(use.parent, [use]);
    else list.push(use);
  }
  const places = new Map<number, boolean>();
  const productive = new Map<number, Occurrence[]>();
  const onPath = new Set<number>();
  const judge = (product: number): boolean | FlattenRefusal => {
    const known = places.get(product);
    if (known !== undefined) return known;
    if (onPath.has(product)) return 'cyclic';
    if (onPath.size >= MAX_DEPTH) return 'too_deep';
    onPath.add(product);
    const kept: Occurrence[] = [];
    for (const use of children.get(product) ?? []) {
      const outcome = judge(use.product);
      if (typeof outcome === 'string') return outcome;
      if (outcome) kept.push(use);
    }
    onPath.delete(product);
    const own = (tree.products[product]?.solids ?? []).some((index) => tree.solids[index] !== undefined);
    productive.set(product, kept);
    places.set(product, own || kept.length > 0);
    return own || kept.length > 0;
  };
  for (const root of tree.roots) {
    const outcome = judge(root);
    if (typeof outcome === 'string') return outcome;
  }
  return productive;
}

/**
 * Every solid of the tree at its world placement, roots at the origin: a part used n times gives n entries. The name is the solid's own (when it
 * is not just its product's, which the reader copies onto a lone solid), else the product's (what the part is: `bolt`; occurrence labels are
 * often generated ids), else the nearest occurrence's, numbered when the product holds several solids; the colour is the solid's, else the
 * product's. Work is linear in the entries placed: empty subtrees are pruned.
 * 'cyclic' when a product contains itself, 'too_deep' past 64 levels, 'too_many' past `limit` entries.
 */
export function flattenTree(tree: ImportedExchange, limit: number): PlacedSolid[] | FlattenRefusal {
  const productive = productiveChildren(tree);
  if (typeof productive === 'string') return productive;
  const placed: PlacedSolid[] = [];
  const visit = (product: number, matrix: Matrix34, label: string | undefined): 'too_many' | null => {
    const record = tree.products[product];
    if (record === undefined) return null;
    const productName = nonEmpty(record.name);
    const fallback = productName ?? label;
    for (const [k, index] of record.solids.entries()) {
      const solid = tree.solids[index];
      if (solid === undefined) continue;
      if (placed.length >= limit) return 'too_many';
      const own = nonEmpty(solid.name) === productName ? undefined : nonEmpty(solid.name);
      const name = own ?? (fallback !== undefined && record.solids.length > 1 ? `${fallback} ${k + 1}` : fallback);
      const color = nonEmpty(solid.color) ?? nonEmpty(record.color);
      placed.push({ solid: index, matrix, ...(name !== undefined ? { name } : {}), ...(color !== undefined ? { color } : {}) });
    }
    for (const use of productive.get(product) ?? []) {
      const outcome = visit(use.product, compose(matrix, use.matrix), nonEmpty(use.name));
      if (outcome !== null) return outcome;
    }
    return null;
  };
  for (const root of tree.roots) {
    if (visit(root, IDENTITY, undefined) !== null) return 'too_many';
  }
  return placed;
}

/** A flat read (no product tree): every solid once, at the origin, with its own name and colour. */
export function flatSolids(read: ImportedShapes): PlacedSolid[] {
  return read.solids.map((solid, index) => {
    const name = nonEmpty(solid.name);
    const color = nonEmpty(solid.color);
    return { solid: index, matrix: IDENTITY, ...(name !== undefined ? { name } : {}), ...(color !== undefined ? { color } : {}) };
  });
}
