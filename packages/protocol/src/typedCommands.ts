/**
 * Compile-time-checked command calls (KI7). `CommandMap` is generated from the registry (`npm run bindings`); the UI's typed dispatch
 * (`src/ui/store/typedDispatch.ts`) checks names and params against it. The untyped `execute` stays the runtime (plans, CLI and saved
 * histories are untyped by nature).
 */

import type { CommandMap } from './bindings/commandMap';

export type CommandName = keyof CommandMap;

/** The params accepted by command `K` (input side of its zod schema). */
export type CommandParams<K extends CommandName> = CommandMap[K];

/** `[params, ...rest]`, with `params` optional when the command needs none (no params, or all optional). */
export type CommandCallArgs<K extends CommandName, Rest extends unknown[] = []> =
  Record<string, never> extends CommandParams<K> ? [params?: CommandParams<K>, ...rest: Rest] : [params: CommandParams<K>, ...rest: Rest];
