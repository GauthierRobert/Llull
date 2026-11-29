/**
 * KI7 typed-bindings generator: `CommandMap` (command name -> accepted params) from the registry. Every command's zod validator is turned into
 * JSON Schema (`z.toJSONSchema`, input side: tuples, unions and optional / defaulted fields stay exact) and that into a TS type. Deterministic.
 * Written by `npm run bindings` (packages/protocol/src/bindings/, one file per toolset); tests/unit/contract/commandBindings.test.ts fails when a file is stale.
 */

import { z } from 'zod';
import { listCommands } from '@core/commands/registry';
import type { CommandDefinition } from '@core/commands/types';
import { toolsetOf } from '@protocol/toolsets';

type Json = { [key: string]: unknown };

/** `#/$defs/<id>` -> the alias name of the command being converted (set per command by `paramsType`). */
let defAliases: ReadonlyMap<string, string> = new Map();

const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const key = (name: string): string => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));

function tupleType(prefix: readonly unknown[], rest: unknown): string {
  const items = prefix.map(toType);
  if (rest !== undefined && rest !== false) items.push(`...(${toType(rest)})[]`);
  return `readonly [${items.join(', ')}]`;
}

function objectType(schema: Json): string {
  const properties = isJson(schema['properties']) ? schema['properties'] : {};
  const required = new Set(Array.isArray(schema['required']) ? (schema['required'] as string[]) : []);
  // `?: T | undefined`: zod's input type; exactOptionalPropertyTypes would reject an explicit `undefined` otherwise.
  const fields = Object.entries(properties).map(([name, child]) =>
    required.has(name) ? `${key(name)}: ${toType(child)}` : `${key(name)}?: ${toType(child)} | undefined`,
  );
  const extra = schema['additionalProperties'];
  if (isJson(extra) && Object.keys(extra).length > 0) fields.push(`[key: string]: ${toType(extra)}`);
  else if (fields.length === 0) return 'Record<string, unknown>';
  return `{ ${fields.join('; ')} }`;
}

function unionOf(types: readonly string[]): string {
  return [...new Set(types)].join(' | ');
}

/** JSON Schema (zod's dialect) -> TS type text. Unknown / unrepresentable shapes widen to `unknown`. */
function toType(schema: unknown): string {
  if (schema === true || !isJson(schema)) return 'unknown';
  if (typeof schema['$ref'] === 'string') return defAliases.get(schema['$ref']) ?? 'unknown';
  if ('const' in schema) return JSON.stringify(schema['const']);
  if (Array.isArray(schema['enum'])) return unionOf(schema['enum'].map((value) => JSON.stringify(value)));
  const branches = schema['anyOf'] ?? schema['oneOf'];
  if (Array.isArray(branches)) return branches.length === 0 ? 'unknown' : unionOf(branches.map(toType));
  if (Array.isArray(schema['allOf'])) return schema['allOf'].map((branch) => `(${toType(branch)})`).join(' & ') || 'unknown';
  const type = schema['type'];
  if (Array.isArray(type)) return unionOf(type.map((one) => toType({ ...schema, type: one })));
  switch (type) {
    case 'string':
      return 'string';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array': {
      if (Array.isArray(schema['prefixItems'])) return tupleType(schema['prefixItems'], schema['items']);
      const item = toType(schema['items']);
      return /^readonly |[|&]/.test(item) ? `readonly (${item})[]` : `readonly ${item}[]`;
    }
    case 'object':
      return objectType(schema);
    default:
      return 'unknown';
  }
}

const pascal = (name: string): string => name.replace(/(^|[_-])(\w)/g, (_match, _sep: string, letter: string) => letter.toUpperCase());

interface CommandType {
  readonly aliases: readonly string[];
  readonly type: string;
}

function paramsType(def: CommandDefinition<unknown>): CommandType {
  if (def.paramsValidator === undefined) return { aliases: [], type: toType({ ...def.paramsSchema }) };
  const json: unknown = z.toJSONSchema(def.paramsValidator, { io: 'input', unrepresentable: 'any', target: 'draft-2020-12' });
  if (!isJson(json)) return { aliases: [], type: 'Record<string, unknown>' };
  const defs = isJson(json['$defs']) ? json['$defs'] : {};
  defAliases = new Map(Object.keys(defs).map((id, index) => [`#/$defs/${id}`, `${pascal(def.name)}Def${index}`]));
  const aliases = Object.entries(defs).map(([id, schema]) => `type ${defAliases.get(`#/$defs/${id}`)} = ${toType(schema)};`);
  // The validator is a loose object (extra keys pass); the typed surface is the declared fields only.
  const root: Json = { ...json, additionalProperties: undefined };
  const noParams = !isJson(root['properties']) || Object.keys(root['properties']).length === 0;
  return { aliases, type: noParams ? 'Record<string, never>' : objectType(root) };
}

const PART_SIZE = 400; // commands per file: keeps every generated file under the 500-line lint cap
const HEADER = [
  '// GENERATED by `npm run bindings` from the command registry (KI7). Do not edit; resolve merge conflicts by re-running it.',
  '// tests/unit/contract/commandBindings.test.ts guards staleness.',
  '',
];
const compact = (text: string): string =>
  text.replaceAll('readonly [number, number, number]', 'V3').replaceAll('readonly [number, number]', 'V2');

/** `V2` / `V3` alias declarations for the ones `text` (after `compact`) uses. */
function vectorAliases(text: string): string[] {
  const compacted = compact(text);
  return [
    ...(/\bV2\b/.test(compacted) ? ['type V2 = readonly [number, number];'] : []),
    ...(/\bV3\b/.test(compacted) ? ['type V3 = readonly [number, number, number];'] : []),
  ];
}

/** Commands grouped by their toolset (stable: a new command touches only its toolset's file); a group over PART_SIZE splits in name order. */
function groupFiles(): { file: string; interfaceName: string; defs: CommandDefinition<unknown>[] }[] {
  const groups = new Map<string, CommandDefinition<unknown>[]>();
  for (const def of listCommands()) {
    const toolset = toolsetOf(def.name) ?? 'core';
    groups.set(toolset, [...(groups.get(toolset) ?? []), def]);
  }
  const out: { file: string; interfaceName: string; defs: CommandDefinition<unknown>[] }[] = [];
  for (const [toolset, defs] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const sorted = [...defs].sort((a, b) => a.name.localeCompare(b.name));
    for (let start = 0; start < sorted.length; start += PART_SIZE) {
      const suffix = start === 0 ? '' : String(start / PART_SIZE + 1);
      out.push({
        file: `${toolset}${suffix}`,
        interfaceName: `CommandMap${pascal(toolset)}${suffix}`,
        defs: sorted.slice(start, start + PART_SIZE),
      });
    }
  }
  return out;
}

/** Generated files by name (relative to `packages/protocol/src/bindings/`): one `<toolset>.ts` per group plus `commandMap.ts`, which joins them. */
export function commandBindingFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  const groups = groupFiles();
  for (const group of groups) {
    const aliases: string[] = [];
    const lines = group.defs.map((def) => {
      const { aliases: own, type } = paramsType(def);
      aliases.push(...own);
      return `  ${key(def.name)}: ${type};`;
    });
    files[`${group.file}.ts`] = [
      ...HEADER,
      ...vectorAliases(`${aliases.join('\n')}\n${lines.join('\n')}`),
      ...aliases.map(compact),
      '',
      `export interface ${group.interfaceName} {`,
      ...lines.map(compact),
      '}',
      '',
    ].join('\n');
  }
  files['commandMap.ts'] = [
    ...HEADER,
    '// `CommandMap[name]` = the params `execute` accepts for that command (input side: defaulted fields are optional).',
    ...groups.map((group) => `import type { ${group.interfaceName} } from './${group.file}';`),
    '',
    `export interface CommandMap extends ${groups.map((group) => group.interfaceName).join(', ')} {}`,
    '',
  ].join('\n');
  return files;
}
