/**
 * Validation of the S3D slice (plant 11 S3D, TECHNICAL_SPEC §7.2): the profile shape and value ranges, the table kinds, the table columns and unique keys.
 * Used by `set_s3d_profile` on the merged profile and by the document extension on load (a file breaking one is refused).
 */

import { appendAll } from '@lib/appendAll';
import { isRecord } from '@lib/isRecord';
import { MAPPING_TABLE_KINDS, S3D_SCHEMA, TABLE_COLUMNS, type MappingTableKind } from './model';
import { rowKey } from './mapping/tables';

export interface ProfileProblem {
  readonly path: string;
  readonly message: string;
}

const SEVERITIES = ['error', 'warning', 'info'];
const RULE_ID = /^S3D-(GEN|REF|STL|PIP|EQP|DAT|PID)-\d{2}$/;

type Check = (value: unknown) => boolean;
const oneOf =
  (...allowed: readonly string[]): Check =>
  (value) =>
    typeof value === 'string' && allowed.includes(value);
const text: Check = (value) => typeof value === 'string' && value.length > 0;
const bool: Check = (value) => typeof value === 'boolean';
const finite: Check = (value) => typeof value === 'number' && Number.isFinite(value);
const positive: Check = (value) => finite(value) && (value as number) > 0;
const wholePositive: Check = (value) => positive(value) && Number.isInteger(value);

interface Leaf {
  readonly path: string;
  readonly check: Check;
  readonly expect: string;
  readonly optional?: boolean;
}

const LEAVES: readonly Leaf[] = [
  { path: 'target.product', check: oneOf('smart3d'), expect: 'smart3d' },
  { path: 'target.version', check: text, expect: 'a non-empty text' },
  { path: 'target.sipVersion', check: text, expect: 'a non-empty text', optional: true },
  { path: 'units.length', check: oneOf('mm', 'm'), expect: 'mm or m' },
  { path: 'units.npdSystem', check: oneOf('in', 'mm'), expect: 'in or mm' },
  { path: 'origin.rotationDeg', check: finite, expect: 'a finite number (degrees)' },
  { path: 'origin.mode', check: oneOf('site_placement', 'none'), expect: 'site_placement or none' },
  { path: 'coordinateLimitM', check: positive, expect: 'a number > 0 (metres)' },
  { path: 'ifc.schema', check: oneOf('IFC4', 'IFC2X3'), expect: 'IFC4 or IFC2X3' },
  { path: 'ifc.maxFacetsPerProduct', check: wholePositive, expect: 'an integer > 0' },
  { path: 'pcf.units.bore', check: oneOf('INCH', 'MM'), expect: 'INCH or MM' },
  { path: 'pcf.units.coords', check: oneOf('MM', 'INCH'), expect: 'MM or INCH' },
  { path: 'pcf.boreMode', check: oneOf('nominal'), expect: 'nominal' },
  { path: 'pcf.strictSkey', check: bool, expect: 'a boolean' },
  { path: 'pcf.itemCode', check: oneOf('commodity', 'llull', 'none'), expect: 'commodity, llull or none' },
  { path: 'pcf.shortCodeAttribute', check: text, expect: 'a non-empty text', optional: true },
  { path: 'steel.sdnfVersion', check: oneOf('3.0'), expect: '3.0' },
  { path: 'equipment.nozzleDirection', check: oneOf('outward'), expect: 'outward' },
  { path: 'equipment.geometry', check: oneOf('step', 'none'), expect: 'step or none' },
  { path: 'equipment.catalogMode', check: oneOf('reference', 'catalog_pack'), expect: 'reference or catalog_pack' },
  { path: 'equipment.bulkloadMode', check: oneOf('append'), expect: 'append (Delete-and-Replace is refused)' },
  { path: 'equipment.sheetFormat', check: oneOf('csv', 'xlsx'), expect: 'csv or xlsx' },
  { path: 'naming.maxNameLength', check: wholePositive, expect: 'an integer > 0' },
  { path: 'naming.forbiddenCharacters', check: (value) => typeof value === 'string', expect: 'a text' },
];

const at = (root: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((node, key) => (isRecord(node) ? node[key] : undefined), root);

const listProblems = (profile: unknown, prefix: string): ProfileProblem[] => {
  const problems: ProfileProblem[] = [];
  const offset = at(profile, 'origin.offsetM');
  if (!Array.isArray(offset) || offset.length !== 3 || !offset.every(finite))
    problems.push({ path: `${prefix}origin.offsetM`, message: 'must be three finite numbers [E, N, El] in metres' });
  const routes = at(profile, 'steel.routes');
  if (!Array.isArray(routes) || routes.length === 0 || !routes.every(oneOf('cis2', 'sdnf')) || new Set(routes).size !== routes.length)
    problems.push({ path: `${prefix}steel.routes`, message: 'must be a non-empty list of distinct cis2 / sdnf' });
  const points = at(profile, 'steel.cardinalPoints');
  if (
    !Array.isArray(points) ||
    points.length === 0 ||
    !points.every((p) => Number.isInteger(p) && (p as number) >= 1 && (p as number) <= 10)
  )
    problems.push({ path: `${prefix}steel.cardinalPoints`, message: 'must be a non-empty list of integers 1 to 10' });
  return problems;
};

const severityProblems = (severity: unknown, prefix: string): ProfileProblem[] => {
  if (!isRecord(severity)) return [{ path: `${prefix}severity`, message: 'must map rule ids to error, warning or info' }];
  return Object.entries(severity).flatMap(([id, value]) => [
    ...(RULE_ID.test(id) ? [] : [{ path: `${prefix}severity.${id}`, message: 'the key must be a rule id such as S3D-STL-03' }]),
    ...(SEVERITIES.includes(String(value)) ? [] : [{ path: `${prefix}severity.${id}`, message: 'must be error, warning or info' }]),
  ]);
};

/** Problems of a complete profile (empty = valid); `prefix` is prepended to every path (`profile.`, `plant.s3d.profile.`). */
export function profileProblems(profile: unknown, prefix = 'profile.'): ProfileProblem[] {
  if (!isRecord(profile)) return [{ path: prefix.replace(/\.$/, ''), message: 'must be an object' }];
  const problems = LEAVES.flatMap((leaf) => {
    const value = at(profile, leaf.path);
    if (value === undefined && leaf.optional === true) return [];
    return leaf.check(value) ? [] : [{ path: `${prefix}${leaf.path}`, message: `must be ${leaf.expect}` }];
  });
  return [...problems, ...listProblems(profile, prefix), ...severityProblems(profile['severity'], prefix)];
}

const isKind = (value: string): value is MappingTableKind => (MAPPING_TABLE_KINDS as readonly string[]).includes(value);

function tableProblems(kind: string, table: unknown): string[] {
  const path = `plant.s3d.tables.${kind}`;
  if (!isKind(kind)) return [`${path}: unknown table (use ${MAPPING_TABLE_KINDS.join(', ')})`];
  if (!isRecord(table) || !Array.isArray(table['rows'])) return [`${path}.rows must be a list`];
  const source = table['source'];
  if (table['kind'] !== kind) return [`${path}.kind must be ${kind}`];
  if (
    !isRecord(source) ||
    typeof source['name'] !== 'string' ||
    typeof source['sha256'] !== 'string' ||
    !oneOf('csv', 'json', 'xlsx')(source['format'])
  )
    return [`${path}.source must be { name, sha256, format csv | json | xlsx }`];
  if (typeof table['unverified'] !== 'boolean') return [`${path}.unverified must be a boolean`];
  const columns = TABLE_COLUMNS[kind];
  const errors: string[] = [];
  const keys = new Set<string>();
  for (const [index, row] of table['rows'].entries()) {
    if (!isRecord(row) || !Object.values(row).every((cell) => ['string', 'number', 'boolean'].includes(typeof cell))) {
      errors.push(`${path}.rows[${index}] must map columns to text, numbers or booleans`);
      continue;
    }
    const missing = [...columns.keys, ...columns.required].filter((column) => row[column] === undefined);
    if (missing.length > 0) errors.push(`${path}.rows[${index}] misses column(s) ${missing.join(', ')}`);
    else {
      const key = rowKey(kind, row);
      if (keys.has(key)) errors.push(`${path}.rows[${index}] repeats the key ${key}`);
      keys.add(key);
    }
  }
  return errors;
}

/** Load-time errors of `plant.s3d` (the extension's `validate`), one text each; empty when the slice is absent or valid. */
export function s3dSliceErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!isRecord(raw)) return ['plant.s3d must be an object'];
  const errors: string[] = [];
  if (raw['schema'] !== S3D_SCHEMA) errors.push(`plant.s3d.schema must be ${S3D_SCHEMA}`);
  for (const problem of profileProblems(raw['profile'], 'plant.s3d.profile.')) errors.push(`${problem.path}: ${problem.message}`);
  const tables = raw['tables'];
  if (!isRecord(tables)) return [...errors, 'plant.s3d.tables must be an object'];
  for (const [kind, table] of Object.entries(tables)) appendAll(errors, tableProblems(kind, table));
  return errors;
}
