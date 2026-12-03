/**
 * Work-package membership and the report (FR-S3P-42): which installable objects a package holds (its own members, by space / system / object, plus those of
 * its descendants), their quantities, and the partition findings: an installable object in no IWP (CWP_UNASSIGNED) or in several (CWP_DOUBLE_ASSIGNED).
 * Everything is derived from the current document at call time: a moved object leaves or enters a space package, a re-routed run changes its length.
 */

import type { CadDocument } from '@core/model/types';
import { appendAll } from '@lib/appendAll';
import { getHvac } from '../hvac/model';
import { getPiping } from '../../plant/piping/model';
import { findSpace, getSpaces } from '../spaces/model';
import { objectIsMember, spaceObjects } from '../spaces/objects';
import { volumeOf } from '../spaces/volume';
import { own } from '../shared/own';
import { getCoordination, statusOf } from '../coordination/model';
import { addQuantities, installables, QUANTITY_KEYS, ZERO_QUANTITIES, type Installable, type Quantities } from './installables';
import { childrenOf, getConstruction, membersOf, packagesOf, type ConstructionSlice, type WorkPackage } from './model';

export interface ReportFinding {
  readonly code: 'CWP_UNASSIGNED' | 'CWP_DOUBLE_ASSIGNED' | 'CWP_MEMBER_MISSING' | 'CWP_QUANTITY_STALE' | 'CWP_LATE';
  readonly objectIds: readonly string[];
  readonly packageIds: readonly string[];
  readonly message: string;
  /** The command that clears the finding (assign_work_package for the partition ones; the repair of a stale object by its kind). */
  readonly fixCommand: string;
}

export interface PackageRow {
  readonly id: string;
  readonly kind: WorkPackage['kind'];
  readonly name: string | null;
  readonly parentId: string | null;
  /** Objects of the package itself and of its descendants, each once. */
  readonly objectCount: number;
  readonly quantities: Quantities;
  readonly objectIds: readonly string[];
  /** Planned dates, objects approved (set_object_status) and the percentage of the package's objects that are approved (null without objects); `late` only when the report was asked as of a date. */
  readonly schedule: {
    readonly plannedStart: string | null;
    readonly plannedEnd: string | null;
    readonly objectsApproved: number;
    /** Objects reported installed (set_installation_progress): the progress that drives percentComplete. */
    readonly objectsInstalled: number;
    readonly percentComplete: number | null;
    readonly late: boolean;
  };
}

export interface WorkPackageReport {
  readonly packages: readonly PackageRow[];
  readonly installable: { readonly count: number; readonly byKind: Readonly<Record<string, number>>; readonly total: Quantities };
  /** Quantities summed over the IWPs against the whole document: equal exactly when every installable object is in exactly one IWP. */
  readonly partition: { readonly iwpSum: Quantities; readonly documentTotal: Quantities; readonly equal: boolean; readonly iwps: number };
  readonly findings: readonly ReportFinding[];
}

/** The command that makes a stale installable measurable: size the duct, route the cable, else re-route the pipe run. */
function staleFix(kind: string): string {
  return kind === 'ductRun' ? 'size_ducts' : kind === 'cable' ? 'route_cables' : 'edit_route';
}

interface Resolved {
  readonly objects: ReadonlySet<string>;
  readonly missing: readonly string[];
}

/** The ids of the document a package member list resolves to now: space contents (centroid rule), the runs of the systems, the named objects. */
class Membership {
  private readonly spaceCache = new Map<string, readonly string[] | null>();
  private spaceList: ReturnType<typeof spaceObjects> | undefined;

  constructor(
    private readonly doc: CadDocument,
    private readonly items: ReadonlyMap<string, Installable>,
  ) {}

  private spaceMembers(reference: string): readonly string[] | null {
    const known = this.spaceCache.get(reference);
    if (known !== undefined) return known;
    const space = findSpace(getSpaces(this.doc), reference);
    const volume = space === undefined ? null : volumeOf(this.doc, space);
    this.spaceList ??= volume === null ? [] : spaceObjects(this.doc);
    const members =
      volume === null
        ? null
        : this.spaceList
            .filter((object) => this.items.has(object.id) && objectIsMember(volume, object, 'centroid'))
            .map((object) => object.id);
    this.spaceCache.set(reference, members);
    return members;
  }

  private systemRuns(system: string): readonly string[] | null {
    const piping = getPiping(this.doc);
    const hvac = getHvac(this.doc);
    if (own(piping.lines, system) !== undefined) return piping.runOrder.filter((id) => piping.runs[id]?.lineId === system);
    if (own(hvac.systems, system) !== undefined) return hvac.runOrder.filter((id) => hvac.runs[id]?.systemId === system);
    return null;
  }

  resolve(pkg: WorkPackage): Resolved {
    const { spaceIds, systems, objectIds } = membersOf(pkg.members);
    const objects = new Set<string>();
    const missing: string[] = [];
    for (const id of spaceIds) {
      const found = this.spaceMembers(id);
      if (found === null) missing.push(id);
      else for (const object of found) objects.add(object);
    }
    for (const id of systems) {
      const found = this.systemRuns(id);
      if (found === null) missing.push(id);
      else for (const run of found) objects.add(run);
    }
    for (const id of objectIds)
      if (this.items.has(id)) objects.add(id);
      else missing.push(id);
    return { objects, missing };
  }
}

/** The package and every package below it, depth first. */
function subtree(slice: ConstructionSlice, root: WorkPackage): WorkPackage[] {
  const found: WorkPackage[] = [];
  const seen = new Set<string>();
  const stack = [root];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (seen.has(next.id)) continue;
    seen.add(next.id);
    found.push(next);
    appendAll(stack, childrenOf(slice, next.id));
  }
  return found;
}

function sumOf(ids: Iterable<string>, items: ReadonlyMap<string, Installable>): Quantities {
  let total = ZERO_QUANTITIES;
  for (const id of ids) total = addQuantities(total, items.get(id)?.quantities ?? ZERO_QUANTITIES);
  return total;
}

const near = (a: Quantities, b: Quantities): boolean =>
  QUANTITY_KEYS.every((key) => Math.abs(a[key] - b[key]) <= 1e-9 * Math.max(1, Math.abs(b[key])));

const join = (ids: readonly string[]): string =>
  ids.length <= 6 ? ids.join(', ') : `${ids.slice(0, 6).join(', ')} and ${ids.length - 6} more`;

const isLate = (pkg: WorkPackage, percent: number | null, asOf: string | undefined): boolean =>
  asOf !== undefined && pkg.plannedEnd !== undefined && pkg.plannedEnd < asOf && (percent === null || percent < 100);

function lateFinding(pkg: WorkPackage, percent: number | null, asOf: string): ReportFinding {
  return {
    code: 'CWP_LATE',
    objectIds: [],
    packageIds: [pkg.id],
    message: `package ${pkg.id} was due ${pkg.plannedEnd} and is ${percent === null ? 0 : percent}% complete as of ${asOf}`,
    fixCommand: 'set_work_package_schedule',
  };
}

/** The coordination object an installable's design status is kept on: a pipe run is approved with its line (set_object_status takes lines, not runs), everything else under its own id. */
function statusKeyOf(doc: CadDocument, item: Installable | undefined): string {
  if (item === undefined) return '';
  return item.kind === 'pipeRun' ? (own(getPiping(doc).runs, item.id)?.lineId ?? item.id) : item.id;
}

/**
 * The report of every package (or of `onlyId` and its subtree) with the partition findings of the whole document.
 * @invariant pure; the findings always cover every installable object and every package (a filter narrows the rows only)
 */
export function workPackageReport(doc: CadDocument, onlyId?: string, asOf?: string): WorkPackageReport {
  const slice = getConstruction(doc);
  const coordination = getCoordination(doc);
  const items = installables(doc);
  const membership = new Membership(doc, items);
  const installed = new Set(slice.installed ?? []);
  const own_ = new Map<string, Resolved>();
  for (const pkg of packagesOf(slice)) own_.set(pkg.id, membership.resolve(pkg));
  const findings: ReportFinding[] = [];
  const rows: PackageRow[] = [];
  for (const pkg of packagesOf(slice)) {
    const missing = own_.get(pkg.id)?.missing ?? [];
    if (missing.length > 0)
      findings.push({
        code: 'CWP_MEMBER_MISSING',
        objectIds: missing,
        packageIds: [pkg.id],
        message: `package ${pkg.id} names ${join(missing)}, which no longer exist${missing.length === 1 ? 's' : ''}`,
        fixCommand: 'assign_work_package',
      });
    const objects = new Set<string>();
    for (const below of subtree(slice, pkg)) for (const id of own_.get(below.id)?.objects ?? []) objects.add(id);
    const approved = [...objects].filter((id) => statusOf(coordination, statusKeyOf(doc, items.get(id)))?.state === 'approved').length;
    const done = [...objects].filter((id) => installed.has(id)).length;
    const percent = objects.size === 0 ? null : +((100 * done) / objects.size).toFixed(2);
    const late = isLate(pkg, percent, asOf);
    if (late) findings.push(lateFinding(pkg, percent, asOf as string));
    rows.push({
      id: pkg.id,
      kind: pkg.kind,
      name: pkg.name ?? null,
      parentId: pkg.parentId ?? null,
      objectCount: objects.size,
      quantities: sumOf(objects, items),
      objectIds: [...objects].sort(),
      schedule: {
        plannedStart: pkg.plannedStart ?? null,
        plannedEnd: pkg.plannedEnd ?? null,
        objectsApproved: approved,
        objectsInstalled: done,
        percentComplete: percent,
        late,
      },
    });
  }
  const iwps = packagesOf(slice).filter((pkg) => pkg.kind === 'iwp');
  const holders = new Map<string, string[]>();
  for (const pkg of iwps) for (const id of own_.get(pkg.id)?.objects ?? []) holders.set(id, [...(holders.get(id) ?? []), pkg.id]);
  const unassigned = [...items.keys()].filter((id) => !holders.has(id));
  const doubled = [...holders].filter(([, packageIds]) => packageIds.length > 1);
  for (const id of unassigned)
    findings.push({
      code: 'CWP_UNASSIGNED',
      objectIds: [id],
      packageIds: [],
      message: `${items.get(id)?.label ?? id} is in no IWP`,
      fixCommand: 'assign_work_package',
    });
  for (const [id, packageIds] of doubled)
    findings.push({
      code: 'CWP_DOUBLE_ASSIGNED',
      objectIds: [id],
      packageIds,
      message: `${items.get(id)?.label ?? id} is in ${packageIds.length} IWPs (${packageIds.join(', ')})`,
      fixCommand: 'assign_work_package',
    });
  for (const [id, item] of items)
    if (item.stale !== undefined && holders.has(id))
      findings.push({
        code: 'CWP_QUANTITY_STALE',
        objectIds: [id],
        packageIds: holders.get(id) ?? [],
        message: `${item.label}: ${item.stale}`,
        fixCommand: staleFix(item.kind),
      });
  const documentTotal = sumOf(items.keys(), items);
  const iwpSum = iwps.reduce((total, pkg) => addQuantities(total, sumOf(own_.get(pkg.id)?.objects ?? [], items)), ZERO_QUANTITIES);
  const byKind: Record<string, number> = {};
  for (const item of items.values()) byKind[item.kind] = (byKind[item.kind] ?? 0) + 1;
  const keep = onlyId === undefined ? rows : rows.filter((row) => subtreeIds(slice, onlyId).has(row.id));
  return {
    packages: keep,
    installable: { count: items.size, byKind, total: documentTotal },
    partition: {
      iwpSum,
      documentTotal,
      equal: unassigned.length === 0 && doubled.length === 0 && near(iwpSum, documentTotal),
      iwps: iwps.length,
    },
    findings,
  };
}

function subtreeIds(slice: ConstructionSlice, id: string): Set<string> {
  const root = own(slice.packages, id);
  return new Set(root === undefined ? [] : subtree(slice, root).map((pkg) => pkg.id));
}
