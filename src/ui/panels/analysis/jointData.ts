// Typed reader over the answers of contact_report and check_contact: one row per bolted connection (pretension) and per contact pair.
// Pure reading: every number comes from the commands, nothing is computed here beyond picking the last step of a row.

import { isRecord } from '@lib/isRecord';

export interface JointUnits {
  readonly force: string;
  readonly stress: string;
  readonly length: string;
}

export type JointStatus = 'ok' | 'warn' | 'fail';

interface JointFinding {
  readonly code: string;
  readonly severity: string;
  readonly message: string;
}

export interface BoltJointRow {
  readonly pretensionId: string;
  readonly name: string;
  readonly stepId: string;
  readonly preload: number;
  readonly axialForce: number;
  /** Smallest closed fraction of the clamp-zone pairs of this bolt; null when the bolt has no pair in its clamp zone. */
  readonly closedFraction: number | null;
  readonly separated: boolean;
  readonly status: JointStatus;
  readonly findings: readonly JointFinding[];
}

export interface PairJointRow {
  readonly pairId: string;
  readonly name: string;
  readonly slave: string;
  readonly master: string;
  readonly stepId: string;
  readonly closedFraction: number;
  readonly slidingFraction: number;
  readonly maxPressure: number | null;
  readonly maxSlip: number;
  readonly status: JointStatus;
  readonly findings: readonly JointFinding[];
}

export interface JointView {
  readonly units: JointUnits;
  readonly bolts: readonly BoltJointRow[];
  readonly pairs: readonly PairJointRow[];
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const num = (value: unknown): number => (typeof value === 'number' ? value : 0);
const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);

/** Last record per `key` (the report lists steps in order). */
function lastBy(rows: readonly Record<string, unknown>[], key: string): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  for (const row of rows) out.set(str(row[key]), row);
  return out;
}

interface Finding extends JointFinding {
  readonly ids: readonly string[];
}

function parseFindings(data: unknown): Finding[] {
  if (!isRecord(data)) return [];
  return records(data['items']).map((item) => ({
    code: str(item['code']),
    severity: str(item['severity']),
    message: str(item['message']),
    ids: Array.isArray(item['ids']) ? item['ids'].map(str) : [],
  }));
}

/** ok without findings, warn with warnings only, fail with any other finding or a separated joint. */
function statusOf(findings: readonly JointFinding[], separated: boolean): JointStatus {
  if (separated || findings.some((finding) => finding.severity !== 'warning')) return 'fail';
  return findings.length > 0 ? 'warn' : 'ok';
}

const toJoint = ({ code, severity, message }: Finding): JointFinding => ({ code, severity, message });

/**
 * The joint table from the `data` of contact_report (`report`) and check_contact (`check`, may be null: the rows then carry no findings).
 * null when `report` is not a contact_report answer.
 */
export function parseJoints(report: unknown, check: unknown): JointView | null {
  if (!isRecord(report) || !Array.isArray(report['rows'])) return null;
  const units = isRecord(report['units']) ? report['units'] : {};
  const findings = parseFindings(check);
  const named = (id: string): JointFinding[] => findings.filter((finding) => finding.ids.includes(id)).map(toJoint);
  const clamp = records(report['clamp']);
  const separated = records(report['separated']);
  const pairNames = new Map(records(report['pairs']).map((pair) => [str(pair['pairId']), pair]));
  const bolts = [...lastBy(records(report['bolts']), 'pretensionId').values()].map((row): BoltJointRow => {
    const pretensionId = str(row['pretensionId']);
    const fractions = clamp.filter((entry) => str(entry['pretensionId']) === pretensionId && str(entry['stepId']) === str(row['stepId']));
    const open = separated.some((entry) => str(entry['pretensionId']) === pretensionId && str(entry['stepId']) === str(row['stepId']));
    const found = named(pretensionId);
    return {
      pretensionId,
      name: str(row['name']) || pretensionId,
      stepId: str(row['stepId']),
      preload: num(row['preload']),
      axialForce: num(row['axialForce']),
      closedFraction: fractions.length === 0 ? null : Math.min(...fractions.map((entry) => num(entry['closedFraction']))),
      separated: open,
      status: statusOf(found, open),
      findings: found,
    };
  });
  const pairs = [...lastBy(records(report['rows']), 'pairId').values()].map((row): PairJointRow => {
    const pairId = str(row['pairId']);
    const pair = pairNames.get(pairId);
    const peak = isRecord(row['maxPressure']) ? row['maxPressure']['value'] : null;
    const found = named(pairId);
    return {
      pairId,
      name: pair === undefined ? pairId : str(pair['name']) || pairId,
      slave: pair === undefined ? '' : str(pair['slave']),
      master: pair === undefined ? '' : str(pair['master']),
      stepId: str(row['stepId']),
      closedFraction: num(row['closedAreaFraction']),
      slidingFraction: num(row['slidingAreaFraction']),
      maxPressure: typeof peak === 'number' ? peak : null,
      maxSlip: num(row['maxSlip']),
      status: statusOf(found, false),
      findings: found,
    };
  });
  return { units: { force: str(units['force']), stress: str(units['stress']), length: str(units['length']) }, bolts, pairs };
}
