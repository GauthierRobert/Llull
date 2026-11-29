/** Typed reads of prim attributes for import_usd: numbers, tuples, arrays, strings, asset paths; a time-sampled attribute reads its first sample (warned once). */

import type { MaterialWarning } from '../importPlan';
import type { UsdValue } from './usdaParser';
import type { StagePrim } from './usdStage';

export class ValueReader {
  readonly warnings: MaterialWarning[] = [];
  private sampled = false;

  warn(code: string, message: string): void {
    this.warnings.push({ code, message });
  }

  /** The value of attribute `name` (its default, else its first time sample), or undefined. */
  value(prim: StagePrim, name: string): UsdValue | undefined {
    const attribute = prim.attributes.get(name);
    if (attribute === undefined) return undefined;
    if (attribute.value !== undefined) return attribute.value;
    const first = attribute.samples?.[0];
    if (first === undefined) return undefined;
    if (!this.sampled) {
      this.sampled = true;
      this.warn('USD_TIME_SAMPLES_IGNORED', `${prim.path} ${name} is animated: the first time sample is imported, the animation is not`);
    }
    return first[1];
  }

  number(prim: StagePrim, name: string): number | undefined {
    const v = this.value(prim, name);
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  }

  string(prim: StagePrim, name: string): string | undefined {
    const v = this.value(prim, name);
    return typeof v === 'string' ? v : undefined;
  }

  /** A tuple of `size` finite numbers. */
  tuple(prim: StagePrim, name: string, size: number): number[] | undefined {
    return tupleOf(this.value(prim, name), size) ?? undefined;
  }

  /** A flat list of numbers (`[1, 2, 3]`). */
  numbers(prim: StagePrim, name: string): number[] | undefined {
    const v = this.value(prim, name);
    if (!Array.isArray(v)) return undefined;
    const out: number[] = [];
    for (const item of v as readonly UsdValue[]) {
      if (typeof item !== 'number' || !Number.isFinite(item)) return undefined;
      out.push(item);
    }
    return out;
  }

  /** A list of `size`-tuples flattened (`[(x, y, z), ...]`); undefined when any entry is not a tuple of `size` numbers. */
  tuples(prim: StagePrim, name: string, size: number): number[] | undefined {
    const v = this.value(prim, name);
    if (!Array.isArray(v)) return undefined;
    const out: number[] = [];
    for (const item of v as readonly UsdValue[]) {
      const tuple = tupleOf(item, size);
      if (tuple === null) return undefined;
      for (const n of tuple) out.push(n);
    }
    return out;
  }
}

/** A tuple of exactly `size` numbers, else null. */
export function tupleOf(value: UsdValue | undefined, size: number): number[] | null {
  if (!Array.isArray(value) || value.length !== size) return null;
  const out: number[] = [];
  for (const item of value as readonly UsdValue[]) {
    if (typeof item !== 'number' || !Number.isFinite(item)) return null;
    out.push(item);
  }
  return out;
}

/** The path of a relationship's first target, or null. */
export const firstTarget = (prim: StagePrim, name: string): string | null => prim.relationships.get(name)?.[0] ?? null;

/** The asset path of an `asset` attribute value. */
export function assetOf(value: UsdValue | undefined): string | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && 'asset' in value && typeof value.asset === 'string'
    ? value.asset
    : null;
}
