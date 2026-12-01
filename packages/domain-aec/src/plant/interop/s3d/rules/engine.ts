/**
 * The S3D rule engine (plant 11 S3D, TECHNICAL_SPEC §5.1): runs the rules of the chosen routes and layers over a view, applies the profile's
 * severity overrides (raise any rule, lower only an `overridable` one; each applied override is reported as S3D-GEN-15) and sorts the findings
 * (severity, first route, rule id, natural order of the first id).
 */

import { minOf } from '@lib/arrayExtrema';
import { appendAll } from '@lib/appendAll';
import { naturalCompare } from '../../../data/naturalSort';
import type { S3dSeverity } from '../model';
import { S3D_ROUTES, type S3dFinding, type S3dLayer, type S3dRoute, type S3dRule, type S3dRuleView } from './types';

const SEVERITY_ORDER: Readonly<Record<S3dSeverity, number>> = { error: 0, warning: 1, info: 2 };

export type S3dStatus = 'pass' | 'warn' | 'fail';

export interface S3dCounts {
  readonly error: number;
  readonly warning: number;
  readonly info: number;
}

/** The severity a rule runs at under the profile overrides; an override that would lower a non-overridable or unforceable rule is ignored. */
export function effectiveSeverity(rule: S3dRule, overrides: Readonly<Record<string, S3dSeverity>>): S3dSeverity {
  const wanted = overrides[rule.id];
  if (wanted === undefined) return rule.severity;
  const lowers = SEVERITY_ORDER[wanted] > SEVERITY_ORDER[rule.severity];
  const selfCheck = rule.layer === 'L0' || rule.layer === 'L4';
  return lowers && (!rule.overridable || rule.unforceable || selfCheck) ? rule.severity : wanted;
}

const routeRank = (routes: readonly S3dRoute[]): number => minOf(routes.map((route) => S3D_ROUTES.indexOf(route)));

const ordinal = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** One group of findings that share severity, first route and rule id, sorted by natural first id, then first path, when a page needs it. */
function sortGroup(group: readonly S3dFinding[]): S3dFinding[] {
  const idAt = new Map([...new Set(group.map((finding) => finding.ids[0] ?? ''))].sort(naturalCompare).map((id, index) => [id, index]));
  const keyed = group.map((finding) => ({ finding, id: idAt.get(finding.ids[0] ?? '') ?? 0, path: finding.paths[0] ?? '' }));
  keyed.sort((a, b) => a.id - b.id || ordinal(a.path, b.path));
  return keyed.map((entry) => entry.finding);
}

/**
 * Findings `offset .. offset + limit` in the order severity, first route, rule id, natural order of the first id, then first path. The findings are
 * grouped by the first three keys (cheap), and only the groups that overlap the page are sorted by id: a one-page check of a large model never sorts
 * every finding.
 */
export function sortedPage(findings: readonly S3dFinding[], offset: number, limit: number): S3dFinding[] {
  const groups = new Map<string, S3dFinding[]>();
  const keyOf = new Map<string, readonly [number, number, string]>();
  for (const finding of findings) {
    const severity = SEVERITY_ORDER[finding.severity];
    const route = routeRank(finding.routes);
    const key = `${severity}|${route}|${finding.ruleId}`;
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [finding]);
      keyOf.set(key, [severity, route, finding.ruleId]);
    } else group.push(finding);
  }
  const ordered = [...keyOf].sort(([, a], [, b]) => a[0] - b[0] || a[1] - b[1] || ordinal(a[2], b[2]));
  const page: S3dFinding[] = [];
  let start = 0;
  for (const [key] of ordered) {
    const group = groups.get(key) ?? [];
    const end = start + group.length;
    if (end > offset && start < offset + limit) {
      const sorted = sortGroup(group);
      appendAll(page, sorted.slice(Math.max(0, offset - start), Math.min(group.length, offset + limit - start)));
    }
    start = end;
    if (start >= offset + limit) break;
  }
  return page;
}

/** Every finding in `sortedPage` order. */
export const sortFindings = (findings: readonly S3dFinding[]): S3dFinding[] => sortedPage(findings, 0, findings.length);

export interface RunOptions {
  readonly layers?: readonly S3dLayer[] | undefined;
}

/** Findings of every rule whose routes meet `view.routes` and whose layer is in `layers` (default all), overrides applied, sorted. */
export const runRules = (rules: readonly S3dRule[], view: S3dRuleView, options: RunOptions = {}): S3dFinding[] =>
  sortFindings(collectFindings(rules, view, options));

/** The findings of `runRules` in rule order, unsorted (a caller that lists one page sorts it with `sortedPage`). */
export function collectFindings(rules: readonly S3dRule[], view: S3dRuleView, options: RunOptions = {}): S3dFinding[] {
  const overrides = view.s3d?.profile.severity ?? {};
  const selected = rules.filter(
    (rule) =>
      rule.routes.some((route) => view.routes.includes(route)) && (options.layers === undefined || options.layers.includes(rule.layer)),
  );
  const findings: S3dFinding[] = [];
  for (const rule of selected) {
    const severity = effectiveSeverity(rule, overrides);
    for (const hit of rule.check(view))
      findings.push({
        ruleId: rule.id,
        code: rule.code,
        severity,
        layer: rule.layer,
        grade: rule.grade,
        routes: rule.routes,
        unforceable: rule.unforceable,
        ids: hit.ids ?? [],
        paths: hit.paths ?? [],
        message: rule.grade === 'C' ? `${hit.message} (grade C evidence: unconfirmed target behaviour)` : hit.message,
        fixHint: hit.fixHint ?? rule.fixHint,
        ...(hit.sourceCode === undefined ? {} : { sourceCode: hit.sourceCode }),
      });
  }
  return findings.concat(overrideFindings(selected, view));
}

/** S3D-GEN-15: one info per applied profile override among the rules that ran. */
function overrideFindings(rules: readonly S3dRule[], view: S3dRuleView): S3dFinding[] {
  const overrides = view.s3d?.profile.severity ?? {};
  return rules
    .filter((rule) => overrides[rule.id] !== undefined && effectiveSeverity(rule, overrides) !== rule.severity)
    .map((rule) => ({
      ruleId: 'S3D-GEN-15',
      code: 'S3D_SEVERITY_OVERRIDDEN',
      severity: 'info',
      layer: 'meta',
      grade: 'L',
      routes: rule.routes,
      unforceable: false,
      ids: [rule.id],
      paths: [`profile.severity.${rule.id}`],
      message: `${rule.id} runs at ${effectiveSeverity(rule, overrides)} instead of ${rule.severity} (profile override)`,
      fixHint: 'remove the override from profile.severity to restore the default severity',
    }));
}

export function countFindings(findings: readonly S3dFinding[]): S3dCounts {
  const counts = { error: 0, warning: 0, info: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
}

export const statusOf = (findings: readonly S3dFinding[]): S3dStatus =>
  findings.some((finding) => finding.severity === 'error')
    ? 'fail'
    : findings.some((finding) => finding.severity === 'warning')
      ? 'warn'
      : 'pass';
