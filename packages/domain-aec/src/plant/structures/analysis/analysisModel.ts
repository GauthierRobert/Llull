/**
 * The structural analysis model of the steel members (S3P-M11, FR-S3P-19, TR-S3P-18): nodes at the distinct member end points, members with section, material and end
 * releases, supports at the column bases and the self-weight of every member as one load case. Built from the same bars as check_steel_members (collectSteelBars),
 * so fireproofing mass is part of the self-weight. Every id is a llull id: members by element id, nodes by their coordinates.
 * @invariant pure; the same document gives the same model in the same order (members in document order)
 */

import type { CadDocument, Vec3 } from '@core/model/types';
import { getBuilding } from '../../../building/model';
import { collectSteelBars, selfWeightPerMetre, type SteelBar } from '../../../industrial/steelDesign/steelMemberBars';

export interface SamNode {
  /** `N<x>_<y>_<z>`: the point in mm (0.01 mm) - a node id depends on its coordinates only, so it survives every edit that does not move the point. */
  readonly id: string;
  readonly point: Vec3;
}

export interface SamMember {
  /** The llull element id of the steel member. */
  readonly id: string;
  readonly nodes: readonly [string, string];
  readonly section: string;
  readonly material: string;
  /** Moment continuity at the start and end: F = continuous, P = released about both bending axes (pinned). */
  readonly releases: string;
  readonly role: string;
  /** False when the section is not in the steel catalogue (no self-weight is written for it). */
  readonly sectionKnown: boolean;
}

export interface SamSupport {
  readonly node: string;
  readonly member: string;
  /** Restrained degrees of freedom: UX,UY,UZ (pinned base) or all six (fixed base). */
  readonly dofs: string;
}

export interface SamLoad {
  readonly caseId: string;
  readonly member: string;
  /** Uniformly distributed load along the member in global Z, N/mm; negative = downward. */
  readonly gz: number;
}

/** A member end that lies on another member between its end nodes: the program must connect them (llull-sam-1 never splits a member). */
export interface SamUnconnected {
  readonly member: string;
  readonly end: 'start' | 'end';
  readonly host: string;
}

export interface SamModel {
  readonly nodes: readonly SamNode[];
  readonly members: readonly SamMember[];
  readonly supports: readonly SamSupport[];
  readonly loadCases: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly loads: readonly SamLoad[];
  readonly unconnected: readonly SamUnconnected[];
}

const KEY_STEP_MM = 0.01;
const ON_AXIS_MM = 1;
const GRID_CELL_MM = 2000;
const MAX_CELLS_PER_MEMBER = 4096;

const keyOf = (point: Vec3): string => point.map((value) => Math.round(value / KEY_STEP_MM)).join(',');
/** A field of a record: whitespace and `#` (a comment start in llull-sam-1) become `_`. */
const token = (text: string, fallback: string): string => (text.trim() === '' ? fallback : text.trim().replaceAll(/[\s#]+/g, '_'));

function distanceToSegment(point: Vec3, a: Vec3, b: Vec3): { distance: number; along: number } {
  const axis: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const length2 = axis[0] ** 2 + axis[1] ** 2 + axis[2] ** 2;
  const offset: Vec3 = [point[0] - a[0], point[1] - a[1], point[2] - a[2]];
  const along = length2 === 0 ? 0 : (offset[0] * axis[0] + offset[1] * axis[1] + offset[2] * axis[2]) / length2;
  const clamped = Math.min(1, Math.max(0, along));
  const nearest: Vec3 = [a[0] + axis[0] * clamped, a[1] + axis[1] * clamped, a[2] + axis[2] * clamped];
  return { distance: Math.hypot(point[0] - nearest[0], point[1] - nearest[1], point[2] - nearest[2]), along };
}

/** Members by grid cell of their bounding box (a member spanning more than MAX_CELLS_PER_MEMBER cells is listed in `wide`). */
function memberGrid(bars: readonly SteelBar[]): { cells: Map<string, number[]>; wide: number[] } {
  const cells = new Map<string, number[]>();
  const wide: number[] = [];
  bars.forEach((bar, index) => {
    const [lo, hi] = [0, 1, 2]
      .map(
        (axis) =>
          [
            Math.min(bar.start[axis] as number, bar.end[axis] as number),
            Math.max(bar.start[axis] as number, bar.end[axis] as number),
          ] as const,
      )
      .reduce<[number[], number[]]>(
        ([mins, maxs], [low, high]) => [
          [...mins, Math.floor((low - ON_AXIS_MM) / GRID_CELL_MM)],
          [...maxs, Math.floor((high + ON_AXIS_MM) / GRID_CELL_MM)],
        ],
        [[], []],
      ) as [number[], number[]];
    const count =
      ((hi[0] as number) - (lo[0] as number) + 1) *
      ((hi[1] as number) - (lo[1] as number) + 1) *
      ((hi[2] as number) - (lo[2] as number) + 1);
    if (count > MAX_CELLS_PER_MEMBER) {
      wide.push(index);
      return;
    }
    for (let x = lo[0] as number; x <= (hi[0] as number); x++)
      for (let y = lo[1] as number; y <= (hi[1] as number); y++)
        for (let z = lo[2] as number; z <= (hi[2] as number); z++) {
          const cell = `${x},${y},${z}`;
          cells.set(cell, [...(cells.get(cell) ?? []), index]);
        }
  });
  return { cells, wide };
}

function unconnectedEnds(bars: readonly SteelBar[], nodeOf: ReadonlyMap<string, string>): SamUnconnected[] {
  const grid = memberGrid(bars);
  const found: SamUnconnected[] = [];
  bars.forEach((bar, index) => {
    for (const end of ['start', 'end'] as const) {
      const point = bar[end];
      const cell = point.map((value) => Math.floor(value / GRID_CELL_MM)).join(',');
      const candidates = new Set([...(grid.cells.get(cell) ?? []), ...grid.wide]);
      for (const other of [...candidates].sort((a, b) => a - b)) {
        const host = bars[other];
        if (host === undefined || other === index) continue;
        if (nodeOf.get(keyOf(host.start)) === nodeOf.get(keyOf(point)) || nodeOf.get(keyOf(host.end)) === nodeOf.get(keyOf(point)))
          continue;
        const { distance, along } = distanceToSegment(point, host.start, host.end);
        if (distance <= ON_AXIS_MM && along > 0 && along < 1) {
          found.push({ member: bar.id, end, host: host.id });
          break;
        }
      }
    }
  });
  return found;
}

const joint = (bar: SteelBar, end: 'start' | 'end'): string => {
  if (bar.role === 'column') return 'F';
  return (end === 'start' ? bar.startJoint : bar.endJoint) === 'rigid' ? 'F' : 'P';
};

/** The analysis model of the steel members (all, or those of `levelId`) with their self-weight when `includeLoads`. */
export function buildAnalysisModel(
  doc: CadDocument,
  options: { readonly levelId?: string | undefined; readonly includeLoads: boolean },
): SamModel {
  const bars = collectSteelBars(doc).filter((bar) => options.levelId === undefined || bar.levelId === options.levelId);
  const elements = getBuilding(doc).elements;
  const nodes: SamNode[] = [];
  const nodeOf = new Map<string, string>();
  for (const bar of bars)
    for (const end of ['start', 'end'] as const) {
      const key = keyOf(bar[end]);
      if (nodeOf.has(key)) continue;
      const id = `N${bar[end].map((value) => String(+value.toFixed(2) + 0)).join('_')}`;
      nodeOf.set(key, id);
      nodes.push({ id, point: bar[end] });
    }
  const nodeAt = (point: Vec3): string => nodeOf.get(keyOf(point)) as string;
  const members: SamMember[] = bars.map((bar) => {
    const element = elements[bar.id];
    return {
      id: bar.id,
      nodes: [nodeAt(bar.start), nodeAt(bar.end)],
      section: token(bar.profileName, 'unknown'),
      material: token(element?.category === 'member' ? element.material : '', 'unspecified'),
      releases: `${joint(bar, 'start')}${joint(bar, 'end')}`,
      role: bar.role,
      sectionKnown: bar.profile !== null,
    };
  });
  const columnEnds = new Set(
    bars.filter((bar) => bar.role === 'column').flatMap((bar) => [`${bar.id}|${keyOf(bar.start)}`, `${bar.id}|${keyOf(bar.end)}`]),
  );
  const supports: SamSupport[] = [];
  for (const bar of bars) {
    if (bar.role !== 'column') continue;
    const base = bar.start[2] <= bar.end[2] ? bar.start : bar.end;
    const key = keyOf(base);
    const stacked = bars.some((other) => other.id !== bar.id && other.role === 'column' && columnEnds.has(`${other.id}|${key}`));
    if (stacked) continue;
    supports.push({ node: nodeAt(base), member: bar.id, dofs: bar.baseFixity === 'fixed' ? 'UX,UY,UZ,RX,RY,RZ' : 'UX,UY,UZ' });
  }
  const loads: SamLoad[] = options.includeLoads
    ? bars.flatMap((bar) =>
        bar.profile === null ? [] : [{ caseId: 'G', member: bar.id, gz: -selfWeightPerMetre(bar.profile, bar.fireproofingKgPerM ?? 0) }],
      )
    : [];
  return {
    nodes,
    members,
    supports,
    loadCases: options.includeLoads ? [{ id: 'G', name: 'self-weight (catalogue mass + fireproofing)' }] : [],
    loads,
    unconnected: unconnectedEnds(bars, nodeOf),
  };
}

const num = (value: number): string => String(+value.toFixed(6) + 0);

/** The `llull-sam-1` text of a model: line oriented, `#` starts a comment, one record per line, single spaces. */
export function writeAnalysisModel(model: SamModel): string {
  const lines = ['# llull-sam-1', 'UNITS mm N'];
  for (const node of model.nodes) lines.push(`NODE ${node.id} ${node.point.map(num).join(' ')}`);
  for (const member of model.members)
    lines.push(`MEMBER ${member.id} ${member.nodes[0]} ${member.nodes[1]} ${member.section} ${member.material} ${member.releases}`);
  for (const support of model.supports) lines.push(`SUPPORT ${support.node} ${support.dofs}`);
  for (const loadCase of model.loadCases) lines.push(`LOADCASE ${loadCase.id} ${loadCase.name}`);
  for (const load of model.loads) lines.push(`LOAD ${load.caseId} member ${load.member} UDL GZ ${num(load.gz)}`);
  for (const gap of model.unconnected)
    lines.push(`# UNCONNECTED ${gap.member} ${gap.end} lies on ${gap.host} between its nodes: connect them in the analysis program`);
  return `${lines.join('\n')}\n`;
}
