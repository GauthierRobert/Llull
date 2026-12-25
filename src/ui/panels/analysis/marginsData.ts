// Typed reader over the `data` of compute_margins (one row per load case x part / target x check). Returns null when the command refused
// (the caller shows its summary). Applied / allowable / location keys carry their unit (appliedMPa, allowablePsi, atMm): found by prefix.

import { isRecord } from '@lib/isRecord';

type FibreView = 'top' | 'bottom' | 'mid';

export interface MarginRowView {
  readonly rowId: string;
  /** Stable row key the disposition signature binds to. */
  readonly rowKey: string;
  readonly part: string;
  readonly region: string;
  readonly fibre: FibreView | null;
  readonly loadCase: string;
  readonly check: string;
  readonly criterion: string;
  readonly applied: number | null;
  readonly allowable: number | null;
  /** Stress unit of applied / allowable, from the key suffix (MPa, Pa, Psi ...). */
  readonly unit: string;
  readonly ms: number | null;
  /** Safety factor the applied stress is multiplied with before the comparison. */
  readonly factor: number | null;
  readonly status: string;
  /** What to show for the status: `FAIL (accepted)` when the command says so, else the status. */
  readonly statusLabel: string;
  /** Stable code of a row that is not assessed (`FEA_MESH_INADEQUATE`), else ''. */
  readonly code: string;
  readonly disposition: string;
  readonly singular: boolean;
  readonly unverified: boolean;
}

export interface MarginsView {
  readonly minMs: number | null;
  readonly warnings: readonly string[];
  readonly reviewRequired: boolean;
  readonly singularScreening: string;
  readonly rows: readonly MarginRowView[];
}

const str = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);

/** The numeric column whose key is `prefix` + a unit suffix (appliedMPa), with that unit. */
function byPrefix(row: Record<string, unknown>, prefix: string): { readonly value: number | null; readonly unit: string } {
  for (const [key, value] of Object.entries(row)) {
    const unit = key.slice(prefix.length);
    if (key.startsWith(prefix) && /^[A-Z][A-Za-z]*$/.test(unit) && typeof value === 'number') return { value, unit };
  }
  return { value: null, unit: '' };
}

function parseRow(entry: unknown): MarginRowView[] {
  if (!isRecord(entry) || typeof entry['rowId'] !== 'string') return [];
  const applied = byPrefix(entry, 'applied');
  const allowable = byPrefix(entry, 'allowable');
  const fibre = entry['fibre'];
  const status = str(entry['status'], '?');
  return [
    {
      rowId: entry['rowId'],
      rowKey: str(entry['rowKey']),
      part: str(entry['part']),
      region: str(entry['region']),
      fibre: fibre === 'top' || fibre === 'bottom' || fibre === 'mid' ? fibre : null,
      loadCase: str(entry['loadCase']),
      check: str(entry['check']),
      criterion: str(entry['criterion']),
      applied: applied.value,
      allowable: allowable.value,
      unit: applied.unit || allowable.unit,
      ms: typeof entry['ms'] === 'number' ? entry['ms'] : null,
      factor: typeof entry['factorApplied'] === 'number' ? entry['factorApplied'] : null,
      status,
      statusLabel: str(entry['statusLabel']) || status,
      code: status === 'NOT_ASSESSED' ? str(entry['code']) : '',
      disposition: str(entry['disposition'], 'none'),
      singular: entry['singular'] === true,
      unverified: entry['unverified'] === true,
    },
  ];
}

/** One line about compute_margins `data.singularScreening` ({ radius { value, unit, defaulted }, excludedNodes, singularityNote? }); '' when absent. */
function screeningText(screening: unknown): string {
  if (!isRecord(screening)) return '';
  const radius = isRecord(screening['radius']) ? screening['radius'] : {};
  const value = typeof radius['value'] === 'number' ? radius['value'] : null;
  const excluded = typeof screening['excludedNodes'] === 'number' ? screening['excludedNodes'] : 0;
  const note = str(screening['singularityNote']);
  const size =
    value === null ? 'no radius' : `radius ${value} ${str(radius['unit'])}${radius['defaulted'] === true ? ' (llull default)' : ''}`;
  return `Singularity screening: ${size}, ${excluded} node(s) excluded${note === '' ? '' : ` — ${note}`}. A peak at a sharp inner corner is reported under Checks.`;
}

/** The min-MS chip tone: a failing singular row keeps the table from reading green. */
export function minMsTone(view: MarginsView): 'info' | 'ok' | 'warn' | 'bad' {
  if (view.minMs !== null && view.minMs < 0) return 'bad';
  if (view.rows.some((row) => row.singular && row.status === 'FAIL')) return 'warn';
  return view.minMs === null ? 'info' : 'ok';
}

export function parseMargins(data: unknown): MarginsView | null {
  if (!isRecord(data) || !Array.isArray(data['rows'])) return null;
  const warnings = Array.isArray(data['warnings']) ? data['warnings'].filter((w): w is string => typeof w === 'string') : [];
  return {
    minMs: typeof data['minMs'] === 'number' ? data['minMs'] : null,
    warnings,
    reviewRequired: data['reviewRequired'] === true,
    singularScreening: screeningText(data['singularScreening']),
    rows: data['rows'].flatMap(parseRow),
  };
}

export function dispositionText(disposition: string): string {
  if (disposition === 'none') return '';
  return disposition === 'pending_human' ? 'pending human review' : disposition.replace(/_/g, ' ');
}

/** Panel tone of a margin status: FAIL bad, MARGINAL and NOT_ASSESSED (inadequate mesh) warn, PASS ok. */
export function statusToneOf(status: string): 'ok' | 'warn' | 'bad' {
  return status === 'FAIL' ? 'bad' : status === 'MARGINAL' || status === 'NOT_ASSESSED' ? 'warn' : 'ok';
}

/** The status groups an analyst filters the margins by, worst first. */
export const MARGIN_GROUPS = ['fail', 'not_assessed', 'marginal', 'pass'] as const;
export type MarginGroup = (typeof MARGIN_GROUPS)[number];

export const MARGIN_GROUP_LABEL: Readonly<Record<MarginGroup, string>> = {
  fail: 'Fail',
  not_assessed: 'Not assessed',
  marginal: 'Marginal',
  pass: 'Pass',
};

export function marginGroupOf(status: string): MarginGroup {
  if (status === 'FAIL') return 'fail';
  if (status === 'NOT_ASSESSED') return 'not_assessed';
  return status === 'MARGINAL' ? 'marginal' : 'pass';
}

/** Rows per status group (singular rows included: they still fail or pass). */
export function tallyMargins(rows: readonly MarginRowView[]): Record<MarginGroup, number> {
  const tally: Record<MarginGroup, number> = { fail: 0, not_assessed: 0, marginal: 0, pass: 0 };
  for (const row of rows) tally[marginGroupOf(row.status)] += 1;
  return tally;
}

/** Worst first: failing rows, then not assessed, marginal, passing; inside a group the lowest margin first. */
export function worstFirst(rows: readonly MarginRowView[]): MarginRowView[] {
  const rank = (row: MarginRowView): number => MARGIN_GROUPS.indexOf(marginGroupOf(row.status));
  return [...rows].sort((a, b) => rank(a) - rank(b) || (a.ms ?? -Infinity) - (b.ms ?? -Infinity));
}

/** Applied x required factor / allowable = 1 / (1 + MS): 1 is the limit, whatever the factor. Null when unknown. */
export function utilisationOf(row: MarginRowView): number | null {
  if (row.ms !== null && row.ms > -1) return 1 / (1 + row.ms);
  if (row.applied === null || row.allowable === null || row.allowable <= 0) return null;
  return (Math.abs(row.applied) * (row.factor ?? 1)) / row.allowable;
}
