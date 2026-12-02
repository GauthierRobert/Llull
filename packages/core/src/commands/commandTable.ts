/**
 * The command table: every registered (guarded) definition, looked up by name. It imports no command, so the engine (`execute`), the
 * context and commands that run other commands can all read it without an import cycle. `registry.ts` fills it with the core catalog and
 * plugins.
 * @invariant names are unique; registration order is preserved (core first, then plugins)
 * @invariant filled only by importing `registry.ts`; surfaces import the API from there
 */

import type { CommandDefinition, ParamsSchema } from './types';
import { guardCommand } from './guard';

const definitions: CommandDefinition<unknown>[] = [];
const byName = new Map<string, CommandDefinition<unknown>>();

/**
 * Register `commands` (each wrapped by `guardCommand`), all or nothing.
 * @failure a name already registered, or repeated within `commands` -> throws, nothing registered
 */
export function registerCommands(source: string, commands: ReadonlyArray<CommandDefinition<unknown>>): void {
  const names = commands.map((command) => command.name);
  const clash = commands.find((command, index) => byName.has(command.name) || names.indexOf(command.name) !== index);
  if (clash) throw new Error(`${source}: command '${clash.name}' is already registered`);
  for (const command of commands) {
    const guarded = guardCommand(command);
    definitions.push(guarded);
    byName.set(guarded.name, guarded);
  }
}

export function listCommands(): ReadonlyArray<CommandDefinition<unknown>> {
  return definitions;
}

export function getCommand(name: string): CommandDefinition<unknown> | undefined {
  return byName.get(name);
}

/** The safety annotations a tool advertises: the `CommandAnnotations` flags an agent acts on, only those set. */
export interface ToolAnnotations {
  readonly readOnly?: true;
  readonly destructive?: true;
  readonly idempotent?: true;
}

/** One tool as the CLI lists, searches and describes it: a registry command, or a host tool (`@protocol`) in the same shape. */
export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  /** The command's `paramsSchema` (JSON Schema object). */
  readonly inputSchema: ParamsSchema;
  /** Present only when at least one flag is set. */
  readonly annotations?: ToolAnnotations;
}

function toolAnnotations(def: CommandDefinition<unknown>): ToolAnnotations | undefined {
  const flags = def.annotations;
  const annotations: ToolAnnotations = {
    ...(flags?.readOnly === true ? { readOnly: true } : {}),
    ...(flags?.destructive === true ? { destructive: true } : {}),
    ...(flags?.idempotent === true ? { idempotent: true } : {}),
  };
  return Object.keys(annotations).length > 0 ? annotations : undefined;
}

/**
 * Tool definitions of every registered command (`llull describe` / `search`, the CLI catalog).
 * @invariant toToolSchemas()[i].name === listCommands()[i].name for all i
 */
export function toToolSchemas(): ToolDefinition[] {
  return definitions.map((d) => {
    const annotations = toolAnnotations(d);
    return { name: d.name, description: d.description, inputSchema: d.paramsSchema, ...(annotations ? { annotations } : {}) };
  });
}
