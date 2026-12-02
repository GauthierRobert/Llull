/**
 * A placed support as it is now (TR-S3P-05, §5.3): the pipe at its point, the assembly (fixed, or the first template whose rule matches when `byRule`), the
 * catalogue row of every slot at the pipe size, the steel it bears on (nearest member in reach, or the named one) and the connector length:
 * hanger rod = steel underside - structure part height - (CL + OD/2 + insulation + pipe part height); a rest / guide / anchor / trunnion leg =
 * (CL - OD/2 - insulation - pipe part height) - (steel top + structure part height). Nothing here is stored: a moved pipe or member re-derives it.
 * @invariant pure; mm
 */

import { own } from '../shared/own';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { collectSteelBars, type SteelBar } from '../../industrial/steelDesign/steelMemberBars';
import { PLAN_TOLERANCE, REACH } from '../../industrial/piping/pipeSupportAttach';
import { bearingOf, findBearingMember } from '../../industrial/piping/pipeSupportMember';
import { getSupports, type AssemblySlot, type AssemblyTemplate, type PlacedSupport, type SupportComponent } from './model';
import { pipeAt, type PipeAt } from './pipeData';
import { referenceLevel } from './reference';
import { getPiping } from '../../plant/piping/model';

export interface SlotPart {
  readonly slot: AssemblySlot;
  readonly catalogId: string;
  readonly row: SupportComponent;
}

export interface SupportBearing {
  /** The steel member; absent when the support bears on a reference (plane, level, slab, elevation). */
  readonly memberId?: string;
  readonly memberMark?: string;
  readonly profile?: string;
  /** What it bears on, for summaries and drawings: "IPE300 B-1" or "plane TOS-PIPERACK". */
  readonly label: string;
  /** Steel underside (hangers) or top (others), or the reference plane, absolute mm. */
  readonly steelLevelMm: number;
  /** Clear vertical gap pipe surface (insulation included) to steel, mm. */
  readonly gapMm: number;
}

export interface ResolvedSupport {
  readonly ok: true;
  readonly support: PlacedSupport;
  readonly pipe: PipeAt;
  readonly assembly: AssemblyTemplate;
  readonly parts: readonly SlotPart[];
  readonly bearing: SupportBearing;
  readonly connectorLengthMm: number;
}

export interface UnresolvedSupport {
  readonly ok: false;
  readonly support: PlacedSupport;
  readonly code:
    | 'HSP_LINE_UNKNOWN'
    | 'HSP_NO_STEEL'
    | 'HSP_NO_COMPONENT_FOR_SIZE'
    | 'HSP_NO_RULE_MATCH'
    | 'HSP_ASSEMBLY_UNKNOWN'
    | 'HSP_REFERENCE_UNKNOWN'
    | 'HSP_REFERENCE_SIDE';
  readonly reason: string;
}

type BearingFailure = Pick<UnresolvedSupport, 'code' | 'reason'>;

const isHanger = (assembly: AssemblyTemplate): boolean => assembly.restraint === 'hanger';

/** Catalogue row of every slot at `dn`, or the first slot without one. */
export function slotParts(doc: CadDocument, assembly: AssemblyTemplate, dn: number): SlotPart[] | string {
  const supports = getSupports(doc);
  const parts: SlotPart[] = [];
  for (const slot of assembly.slots) {
    let found: SlotPart | undefined;
    for (const catalogId of supports.catalogOrder) {
      const row = own(supports.catalogs, catalogId)?.components.find(
        (candidate) => candidate.type === slot.componentType && (candidate.dn === undefined || candidate.dn.includes(dn)),
      );
      if (row !== undefined) {
        found = { slot, catalogId, row };
        break;
      }
    }
    if (found === undefined) return `no ${slot.componentType} row fits DN${dn}`;
    if (slot.role !== 'connector' && found.row.heightMm === undefined)
      return `the ${slot.componentType} row of ${found.catalogId} gives no heightMm (the ${slot.role} part sets the rod / leg length)`;
    parts.push(found);
  }
  return parts;
}

/** The reference plane under `point` (a pipe centreline or a strut face) of a support without steel: its level and the clear gap `radius` beyond `point` (negative = the plane is on the wrong side). */
export function planeBearing(
  doc: CadDocument,
  reference: NonNullable<PlacedSupport['reference']>,
  point: Vec3,
  radius: number,
  hanger: boolean,
  restraint: string,
): SupportBearing | BearingFailure {
  const level = referenceLevel(doc, reference, hanger, point);
  if (typeof level === 'string') return { code: 'HSP_REFERENCE_UNKNOWN', reason: level };
  const gap = hanger ? level.levelMm - (point[2] + radius) : point[2] - radius - level.levelMm;
  if (gap < 0)
    return {
      code: 'HSP_REFERENCE_SIDE',
      reason: `${level.label} (EL ${+level.levelMm.toFixed(3)}) is ${hanger ? 'below the top' : 'above the underside'}: a ${restraint} needs it ${hanger ? 'above' : 'below'}`,
    };
  return { label: level.label, steelLevelMm: level.levelMm, gapMm: gap };
}

/** Steel for a support at `point` (a hanger above it, else below it): the named member or the nearest in reach; `radius` = half the diameter of what hangs / stands there. */
export function memberBearing(
  bars: readonly SteelBar[],
  point: Vec3,
  radius: number,
  hanger: boolean,
  memberId: string | undefined,
): SupportBearing | string {
  const type = hanger ? 'hanger' : 'shoe';
  const diameter = 2 * radius;
  const limits = { maxReach: hanger ? REACH.above : REACH.below, planTolerance: PLAN_TOLERANCE };
  const named = memberId === undefined ? undefined : bars.find((bar) => bar.id === memberId || bar.mark === memberId);
  if (memberId !== undefined && named === undefined) return `member ${memberId} does not exist`;
  const hit =
    named === undefined ? findBearingMember(bars, type, point, diameter, limits) : bearingOf(named, type, point, diameter, limits);
  if (hit === null)
    return `no member within reach ${hanger ? 'above' : 'below'} the support at ${JSON.stringify(point.map((value) => +value.toFixed(3)))}`;
  if (typeof hit === 'string') return hit;
  const bar = bars.find((candidate) => candidate.id === hit.memberId) as SteelBar;
  return {
    memberId: bar.id,
    memberMark: bar.mark,
    profile: bar.profileName,
    label: `${bar.profileName} ${bar.mark}`,
    steelLevelMm: hanger ? point[2] + radius + hit.gap : point[2] - radius - hit.gap,
    gapMm: hit.gap,
  };
}

/** Connector length between the pipe part and the structure part. */
export function connectorLength(pipe: PipeAt, assembly: AssemblyTemplate, parts: readonly SlotPart[], bearing: SupportBearing): number {
  const height = (role: AssemblySlot['role']): number =>
    parts.filter((part) => part.slot.role === role).reduce((sum, part) => sum + (part.row.heightMm ?? 0), 0);
  const radius = pipe.odMm / 2 + pipe.insulationMm;
  return isHanger(assembly)
    ? bearing.steelLevelMm - height('structure') - (pipe.point[2] + radius + height('pipe'))
    : pipe.point[2] - radius - height('pipe') - (bearing.steelLevelMm + height('structure'));
}

function ruleMatches(assembly: AssemblyTemplate, pipe: PipeAt, gapMm: number): boolean {
  const rule = assembly.rule;
  if (rule === undefined) return true;
  const within = (value: number | undefined, min: number | undefined, max: number | undefined): boolean =>
    (min === undefined || (value !== undefined && value >= min)) && (max === undefined || (value !== undefined && value <= max));
  return (
    within(pipe.dn, rule.dnMin, rule.dnMax) &&
    within(pipe.insulationMm, undefined, rule.insulationMaxMm) &&
    within(pipe.designTempC, undefined, rule.temperatureMaxC) &&
    within(gapMm, undefined, rule.maxDistanceToSteelMm)
  );
}

function tryTemplate(
  doc: CadDocument,
  bars: readonly SteelBar[],
  support: PlacedSupport,
  pipe: PipeAt,
  assembly: AssemblyTemplate,
): ResolvedSupport | UnresolvedSupport {
  const parts = slotParts(doc, assembly, pipe.dn);
  if (typeof parts === 'string') return { ok: false, support, code: 'HSP_NO_COMPONENT_FOR_SIZE', reason: `${assembly.id}: ${parts}` };
  const radius = pipe.odMm / 2 + pipe.insulationMm;
  const bearing =
    support.reference === undefined
      ? memberBearing(bars, pipe.point, radius, isHanger(assembly), support.memberId)
      : planeBearing(doc, support.reference, pipe.point, radius, isHanger(assembly), assembly.restraint);
  if (typeof bearing === 'string') return { ok: false, support, code: 'HSP_NO_STEEL', reason: bearing };
  if ('code' in bearing) return { ok: false, support, ...bearing };
  const length = connectorLength(pipe, assembly, parts, bearing);
  if (!(length >= 0))
    return {
      ok: false,
      support,
      code: support.reference === undefined ? 'HSP_NO_STEEL' : 'HSP_REFERENCE_SIDE',
      reason: `${assembly.id} does not fit between the pipe and ${bearing.label} (${+length.toFixed(3)} mm)`,
    };
  return { ok: true, support, pipe, assembly, parts, bearing, connectorLengthMm: length };
}

/** The support as it is in `doc` (`bars` = the steel of `doc`, passed in so a batch reads it once). */
export function resolveSupport(
  doc: CadDocument,
  support: PlacedSupport,
  bars: readonly SteelBar[] = collectSteelBars(doc),
): ResolvedSupport | UnresolvedSupport {
  const run = own(getPiping(doc).runs, support.runId);
  if (run === undefined) return { ok: false, support, code: 'HSP_LINE_UNKNOWN', reason: `run ${support.runId} no longer exists` };
  const pipe = pipeAt(doc, run, support.alongMm);
  if (typeof pipe === 'string') return { ok: false, support, code: 'HSP_LINE_UNKNOWN', reason: pipe };
  const supports = getSupports(doc);
  if (!support.byRule) {
    const assembly = support.assemblyId === undefined ? undefined : own(supports.assemblies, support.assemblyId);
    return assembly === undefined
      ? { ok: false, support, code: 'HSP_ASSEMBLY_UNKNOWN', reason: `assembly ${support.assemblyId ?? '(none)'} is not defined` }
      : tryTemplate(doc, bars, support, pipe, assembly);
  }
  const reasons: string[] = [];
  for (const id of supports.assemblyOrder) {
    const assembly = own(supports.assemblies, id) as AssemblyTemplate;
    const attempt = tryTemplate(doc, bars, support, pipe, assembly);
    if (attempt.ok && ruleMatches(assembly, pipe, attempt.bearing.gapMm)) return attempt;
    reasons.push(attempt.ok ? `${id}: rule does not match` : attempt.reason);
  }
  return { ok: false, support, code: 'HSP_NO_RULE_MATCH', reason: reasons.join('; ') || 'no assembly is defined' };
}
