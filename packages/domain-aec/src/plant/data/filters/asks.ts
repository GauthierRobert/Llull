/** Asks of stored filters: which params a filter (and the filters below it) asks, whether answers fit them, and whether a compound joins conflicting asks. Shared by the commands and the load validator. */

import { appendAll } from '@lib/appendAll';
import type { PlantValue } from '../model';
import { valueProblem } from './conditions';
import type { FilterAsk, ObjectFilter, ObjectFilterStore } from './model';

export type FilterArgs = Readonly<Record<string, PlantValue | readonly PlantValue[]>>;

export interface ArgsProblem {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly path: string;
}

/** The asks of `filterId` and of every filter below it (a filter reached twice counts once), in definition order. */
export function asksOf(store: ObjectFilterStore, filterId: string): FilterAsk[] {
  const seen = new Set<string>();
  const asks: FilterAsk[] = [];
  const visit = (id: string): void => {
    if (seen.has(id) || !Object.hasOwn(store.filters, id)) return;
    seen.add(id);
    const filter = store.filters[id] as ObjectFilter;
    if (filter.kind === 'asking') appendAll(asks, filter.asks);
    if (filter.kind === 'compound') for (const member of filter.filterIds) visit(member);
  };
  visit(filterId);
  return asks;
}

export function argsProblem(store: ObjectFilterStore, filterId: string, args: FilterArgs): ArgsProblem | null {
  const asks = asksOf(store, filterId);
  for (const ask of asks) {
    if (!Object.hasOwn(args, ask.param))
      return {
        ok: false,
        code: 'DAT_FILTER_ARG_MISSING',
        message: `filter ${filterId} asks for "${ask.param}" (${ask.prompt ?? `${ask.field} ${ask.op}`}): give it in args`,
        path: `args.${ask.param}`,
      };
    const problem = valueProblem(ask.op, args[ask.param]);
    if (problem !== null)
      return { ok: false, code: 'DAT_FILTER_ARG_INVALID', message: `args.${ask.param}: ${problem}`, path: `args.${ask.param}` };
  }
  const names = new Set(asks.map((ask) => ask.param));
  const extra = Object.keys(args).find((name) => !names.has(name));
  return extra === undefined
    ? null
    : {
        ok: false,
        code: 'DAT_FILTER_ARG_INVALID',
        message: `filter ${filterId} has no ask "${extra}" (asks: ${[...names].join(', ') || 'none'})`,
        path: `args.${extra}`,
      };
}

/** A compound whose joined filters ask the same param with another field or operator (one answer cannot fit both), or null. */
export function askConflict(store: ObjectFilterStore): string | null {
  for (const filter of Object.values(store.filters)) {
    if (filter.kind !== 'compound') continue;
    const seen = new Map<string, FilterAsk>();
    for (const ask of asksOf(store, filter.id)) {
      const known = seen.get(ask.param);
      if (known !== undefined && (known.field !== ask.field || known.op !== ask.op))
        return `compound ${filter.id} joins filters that ask "${ask.param}" with different fields or operators (${known.field} ${known.op} / ${ask.field} ${ask.op})`;
      seen.set(ask.param, ask);
    }
  }
  return null;
}
