/** argv parsing for the `llull` CLI. No I/O. */

import { DEFAULT_DOCUMENT_PATH } from '@protocol/documentFiles';
import { appendAll } from '@lib/appendAll';

/** Flags that never take a value (`--json`, not `--json yes`). */
const BOOLEAN_FLAGS: ReadonlySet<string> = new Set(
  (
    'json dry-run validate continue force force-overwrite help quiet progress app no-fit with-scans with-results ' +
    'apply attach no-ground quaternion sensor-noise minimise minimize'
  ).split(' '),
);

export interface ParsedArgv {
  readonly positionals: readonly string[]; // the subcommand first
  readonly flags: Readonly<Record<string, string | true>>;
}

/**
 * Split argv into positionals and flags. `--` ends flag parsing; `-h` is `--help`.
 * @failure a value flag at the end of argv (no value) -> recorded as `true`; `missingValueFlag` finds it
 */
export function parseArgv(argv: readonly string[]): ParsedArgv {
  const positionals: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? '';
    if (arg === '--') {
      appendAll(positionals, argv.slice(index + 1));
      break;
    }
    if (arg === '-h') {
      flags['help'] = true;
      continue;
    }
    if (!arg.startsWith('--') || arg.length === 2) {
      positionals.push(arg);
      continue;
    }
    const body = arg.slice(2);
    const equals = body.indexOf('=');
    if (equals >= 0) {
      flags[body.slice(0, equals)] = body.slice(equals + 1);
      continue;
    }
    const next = argv[index + 1];
    if (BOOLEAN_FLAGS.has(body) || next === undefined || next.startsWith('--')) {
      flags[body] = true;
      continue;
    }
    flags[body] = next;
    index++;
  }
  return { positionals, flags };
}

/** Flags that need a value; `--save` alone is a mistake, never "on". */
const VALUE_FLAGS = [
  'doc',
  'server',
  'token',
  'save',
  'kernel',
  'toolset',
  'limit',
  'timeout',
  'confirm-key',
  'passphrase-env',
  'manifest-sha256',
  'param-file',
] as const;

export function missingValueFlag(parsed: ParsedArgv): string | undefined {
  return VALUE_FLAGS.find((name) => parsed.flags[name] === true);
}

/** Value flags of one subcommand each (vault, keys / release / lotar / audit, fuzz, sitl, crashes, pack), read where that subcommand runs. */
const SUBCOMMAND_VALUE_FLAGS = (
  'to out dir vault store session user key name kind meaning revision export-confirmation organization-id organization-name fea-store ' +
  'max-bytes max-entries kinds max-steps from count jobs report scenario body rotors max-rpm wind-ned engine integrator ground-contact ' +
  'ground-z ground-friction rolling slope-deg downhill-deg downhill-bearing-deg step-us noise-seed home frames idle-s start-s port'
).split(' ');

/** Every flag some subcommand reads: anything else is a typo (`--dry-rn`) or a tool param given as a flag (`--units mm`), never ignored. */
const KNOWN_FLAGS: ReadonlySet<string> = new Set([...BOOLEAN_FLAGS, ...VALUE_FLAGS, ...SUBCOMMAND_VALUE_FLAGS]);

/** Edit distance (insert / delete / substitute), for the "did you mean" of an unknown flag. */
function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++)
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/** The known flag closest to `name` (at most 2 edits), or null. */
function closestFlag(name: string): string | null {
  let best: { name: string; distance: number } | null = null;
  for (const known of [...KNOWN_FLAGS].sort()) {
    const distance = editDistance(name, known);
    if (distance <= 2 && (best === null || distance < best.distance)) best = { name: known, distance };
  }
  return best?.name ?? null;
}

/**
 * The usage error for the flags no subcommand reads, or null when there are none. A flag named like a param of the tool being run
 * (`toolParams`) is that param given the wrong way: the hint shows it as key=value.
 */
export function unknownFlagError(parsed: ParsedArgv, toolParams: readonly string[], extra: readonly string[] = []): string | null {
  const unknown = Object.keys(parsed.flags).filter((name) => !KNOWN_FLAGS.has(name) && !extra.includes(name));
  if (unknown.length === 0) return null;
  const problems = unknown.map((name) => {
    const value = parsed.flags[name];
    if (toolParams.includes(name))
      return `--${name} is not a flag: pass tool params as key=value (${name}=${typeof value === 'string' ? value : '...'}).`;
    const near = closestFlag(name);
    return `unknown flag --${name}${near === null ? '' : ` (did you mean --${near}?)`}.`;
  });
  const valid = [...KNOWN_FLAGS].sort().map((name) => `--${name}`);
  return `${problems.join(' ')} Nothing was run. Valid flags: ${valid.join(' ')}.`;
}

/** A value flag as a string; `undefined` when absent or given without a value. */
export function stringFlag(parsed: ParsedArgv, name: string): string | undefined {
  const value = parsed.flags[name];
  return typeof value === 'string' ? value : undefined;
}

/** A boolean flag: present (with no value, or any value but `false`/`0`). */
export function booleanFlag(parsed: ParsedArgv, name: string): boolean {
  const value = parsed.flags[name];
  return value !== undefined && value !== 'false' && value !== '0';
}

const looksLikeJson = (text: string): boolean => /^[{["]/.test(text.trim());

/** `value` as JSON when it parses, else the raw string. */
function scalarValue(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

export type ParamsSource =
  | { readonly kind: 'json'; readonly text: string }
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'stdin' }
  | { readonly kind: 'pairs'; readonly params: Record<string, unknown> };

/**
 * Params from one JSON literal, `@file.json`, `-` (stdin), or `key=value` pairs (values JSON-parsed when they can be,
 * except `stringKeys`: `name=123` stays "123").
 * @failure a token that is none of these -> Error naming it
 */
export function paramsSource(tokens: readonly string[], stringKeys: ReadonlySet<string> = new Set()): ParamsSource {
  const first = tokens[0];
  if (first === undefined) return { kind: 'pairs', params: {} };
  if (tokens.length === 1) {
    if (first === '-') return { kind: 'stdin' };
    if (first.startsWith('@')) return { kind: 'file', path: first.slice(1) };
    if (looksLikeJson(first)) return { kind: 'json', text: first };
  }
  const params: Record<string, unknown> = {};
  for (const token of tokens) {
    const equals = token.indexOf('=');
    if (equals <= 0) {
      throw new Error(`"${token}" is not key=value; pass params as key=value pairs, one JSON object, @file.json or - (stdin).`);
    }
    const key = token.slice(0, equals);
    params[key] = stringKeys.has(key) ? token.slice(equals + 1) : scalarValue(token.slice(equals + 1));
  }
  return { kind: 'pairs', params };
}

/** `--app` / `--server app`: the running desktop app, resolved from its discovery file. */
export const APP_SERVER = 'app';

export interface CliTarget {
  readonly server: string | undefined; // URL, `APP_SERVER`, or undefined = local doc file
  readonly doc: string;
}

/** The one target resolution: `--app` > `--server` > `$LLULL_SERVER`; doc: `--doc` > `$LLULL_DOC` > default. */
export function cliTarget(parsed: ParsedArgv, env: Readonly<Record<string, string | undefined>>): CliTarget {
  return {
    server: booleanFlag(parsed, 'app') ? APP_SERVER : (stringFlag(parsed, 'server') ?? env['LLULL_SERVER']),
    doc: stringFlag(parsed, 'doc') ?? env['LLULL_DOC'] ?? DEFAULT_DOCUMENT_PATH,
  };
}
