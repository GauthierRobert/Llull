/**
 * Registry of To Do List providers (TR-S3P-10): a provider is a pure function of the document that returns findings. Plugins of this package (interference,
 * electrical, ...) register theirs from `onInstall`; registering a name again replaces the provider (idempotent).
 */

import type { CadDocument } from '@core/model/types';
import type { ExecutionContext } from '@core/commands/types';
import type { ProviderFinding } from './todo/types';

export interface TodoProvider {
  /** Unique name, e.g. `check_piping`; names the provider in `data.counts.byProvider`. */
  readonly name: string;
  /** Discipline the findings belong to (`piping`, `equipment`, `data`, `pid`, `structure`, `integrity`, ...): the `disciplines` filter of todo_list. */
  readonly discipline: string;
  /** @invariant pure: reads `doc` (and the registered commands) only; returns findings in any order, the aggregator sorts them */
  collect(doc: CadDocument, ctx: ExecutionContext | undefined): readonly ProviderFinding[];
}

const providers = new Map<string, TodoProvider>();

export function registerTodoProvider(provider: TodoProvider): void {
  providers.set(provider.name, provider);
}

export function unregisterTodoProvider(name: string): void {
  providers.delete(name);
}

export const todoProviders = (): readonly TodoProvider[] => [...providers.values()];
