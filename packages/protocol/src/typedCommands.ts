/**
 * Compile-time-checked command calls (KI7). `CommandMap` is generated from the registry (`npm run bindings`); `executeTyped` is `execute` with
 * the name and params checked against it. The untyped `execute` stays the runtime (plans, CLI and saved histories are untyped by nature).
 */

import { execute } from '@core/commands/registry';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import type { CommandMap } from './bindings/commandMap';

export type CommandName = keyof CommandMap;

/** The params accepted by command `K` (input side of its zod schema). */
export type CommandParams<K extends CommandName> = CommandMap[K];

/** `[params, ...rest]`, with `params` optional when the command needs none (no params, or all optional). */
export type CommandCallArgs<K extends CommandName, Rest extends unknown[] = []> =
  Record<string, never> extends CommandParams<K> ? [params?: CommandParams<K>, ...rest: Rest] : [params: CommandParams<K>, ...rest: Rest];

/** `execute(doc, name, params, ctx?)` with `name` and `params` checked at compile time. Same runtime path, same validation. */
export function executeTyped<K extends CommandName>(
  doc: CadDocument,
  name: K,
  ...[params, ctx]: CommandCallArgs<K, [ctx?: ExecutionContext]>
): CommandResult {
  return ctx === undefined ? execute(doc, name, params ?? {}) : execute(doc, name, params ?? {}, ctx);
}
