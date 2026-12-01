/** Uniform spatial grid over boxes: the items whose box, grown by `reach`, contains a point (candidates for a nearest-item query within `reach`). */
import type { Vec3 } from '@core/model/types';

export function boxGrid<T>(
  items: readonly T[],
  boxOf: (item: T) => readonly [Vec3, Vec3],
  reach: number,
  cell: number,
): (point: Vec3) => readonly T[] {
  const at = (value: number): number => Math.floor(value / cell);
  const cells = new Map<string, { item: T; low: Vec3; high: Vec3 }[]>();
  for (const item of items) {
    const [low, high] = boxOf(item);
    const entry = { item, low, high };
    for (let i = at(low[0] - reach); i <= at(high[0] + reach); i += 1)
      for (let j = at(low[1] - reach); j <= at(high[1] + reach); j += 1)
        for (let k = at(low[2] - reach); k <= at(high[2] + reach); k += 1) {
          const key = `${i},${j},${k}`;
          const known = cells.get(key);
          if (known === undefined) cells.set(key, [entry]);
          else known.push(entry);
        }
  }
  const inside = (point: Vec3, { low, high }: { low: Vec3; high: Vec3 }): boolean =>
    [0, 1, 2].every((k) => (point[k] as number) >= (low[k] as number) - reach && (point[k] as number) <= (high[k] as number) + reach);
  return (point) =>
    (cells.get(`${at(point[0])},${at(point[1])},${at(point[2])}`) ?? []).filter((entry) => inside(point, entry)).map((entry) => entry.item);
}

/** Axis-aligned box of a point list. */
export function boxOfPoints(points: readonly Vec3[]): readonly [Vec3, Vec3] {
  const low: [number, number, number] = [Infinity, Infinity, Infinity];
  const high: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const p of points)
    for (let k = 0; k < 3; k += 1) {
      low[k] = Math.min(low[k] as number, p[k] as number);
      high[k] = Math.max(high[k] as number, p[k] as number);
    }
  return [low, high];
}
