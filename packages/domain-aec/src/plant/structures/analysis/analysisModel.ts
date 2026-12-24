/**
 * The structural analysis model of the steel members (S3P-M11, FR-S3P-19, TR-S3P-18): nodes at the member end points, members with section, material and end releases (split where
 * beams frame into them), supports at the column bases, the loads check_steel_members derives (self weight incl. fireproofing, floors, equipment, pipes, trays, stair landings), a wind load
 * given as a project input, and the EN 1990 load combinations. Built from the same bars as check_steel_members (collectSteelBars). Every id is a llull id: members by element id (a split
 * member `<id>/<k>`), nodes by their coordinates.
 * @invariant pure; the same document gives the same model in the same order (members in document order)
 */

import type { CadDocument, Vec3 } from '@core/model/types';
import { getBuilding } from '../../../building/model';
import { centroidLinkScaled } from '../../../steel/cardinal';
import { collectSteelBars, type SteelBar } from '../../../industrial/steelDesign/steelMemberBars';
import { combinations, loadsOf, type LoadOptions, type SamCombination, type SamLoad, type Segment } from './analysisLoads';
import { cutsByHost, jointsOf, type Joint } from './analysisSplit';

export type { LoadOptions, SamCombination, SamLoad } from './analysisLoads';

export interface SamNode {
  /** `N<x>_<y>_<z>`: the point in mm (0.01 mm) - a node id depends on its coordinates only, so it survives every edit that does not move the point. */
  readonly id: string;
  readonly point: Vec3;
}

export interface SamMember {
  /** The llull element id of the steel member, or `<id>/<k>` for the k-th piece of a member split at a joint. */
  readonly id: string;
  /** The element id of the steel member this piece belongs to. */
  readonly parent: string;
  readonly nodes: readonly [string, string];
  readonly section: string;
  readonly material: string;
  /** Moment continuity at the start and end: F = continuous, P = released about both bending axes (pinned); the cut of a split member is F. */
  readonly releases: string;
  readonly role: string;
  /** False when the section is not in the steel catalogue (no self-weight is written for it). */
  readonly sectionKnown: boolean;
  /** Rigid link (mm, global axes) from each node (on the cardinal-point axis) to the section centroid line; absent for cardinal point 5. */
  readonly link?: readonly [Vec3, Vec3];
}

export interface SamSupport {
  readonly node: string;
  readonly member: string;
  /** Restrained degrees of freedom: UX,UY,UZ (pinned base) or all six (fixed base). */
  readonly dofs: string;
}

/** A member end that lies on another member between its nodes (only without splitting): the program must connect them. */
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
  /** What the load take-down left out (a slab without beams, a material without a density, equipment on grade). */
  readonly loadWarnings: readonly string[];
  readonly combinations: readonly SamCombination[];
  readonly unconnected: readonly SamUnconnected[];
  /** Number of steel members (elements) of the scope: members.length when nothing is split. */
  readonly elements: number;
}

const lerp = (link: readonly [Vec3, Vec3], t: number): Vec3 => [
  link[0][0] + (link[1][0] - link[0][0]) * t,
  link[0][1] + (link[1][1] - link[0][1]) * t,
  link[0][2] + (link[1][2] - link[0][2]) * t,
];
const KEY_STEP_MM = 0.01;
const keyOf = (point: Vec3): string => point.map((value) => Math.round(value / KEY_STEP_MM)).join(',');
const nodeIdOf = (point: Vec3): string => `N${point.map((value) => String(+value.toFixed(2) + 0)).join('_')}`;
const token = (text: string, fallback: string): string => (text.trim() === '' ? fallback : text.trim().replaceAll(/[\s#]+/g, '_'));

const joint = (bar: SteelBar, end: 'start' | 'end'): string => {
  if (bar.role === 'column') return 'F';
  return (end === 'start' ? bar.startJoint : bar.endJoint) === 'rigid' ? 'F' : 'P';
};

export interface BuildOptions {
  readonly levelId?: string | undefined;
  readonly includeLoads: boolean;
  /** Split a member where another member's end lies on it (default); false keeps members whole and lists the ends as unconnected. */
  readonly splitAtJoints: boolean;
  readonly loads: LoadOptions;
}

interface Piece {
  readonly segment: Segment;
  readonly bar: SteelBar;
  readonly from: Vec3;
  readonly to: Vec3;
  readonly first: boolean;
  readonly last: boolean;
}

/** The pieces of every bar: the whole bar, or its parts between the cuts (each cut at the node point of the member that ends on it). */
function piecesOf(
  bars: readonly SteelBar[],
  cuts: ReadonlyMap<number, ReadonlyArray<{ readonly alongMm: number; readonly point: Vec3 }>>,
): Piece[] {
  return bars.flatMap((bar, index): Piece[] => {
    const own = cuts.get(index) ?? [];
    if (own.length === 0)
      return [
        {
          segment: { id: bar.id, parent: bar.id, startMm: 0, endMm: bar.length },
          bar,
          from: bar.start,
          to: bar.end,
          first: true,
          last: true,
        },
      ];
    const stops = [{ alongMm: 0, point: bar.start }, ...own, { alongMm: bar.length, point: bar.end }];
    return stops
      .slice(1)
      .map((stop, k) => ({
        segment: { id: `${bar.id}/${k + 1}`, parent: bar.id, startMm: (stops[k] as { alongMm: number }).alongMm, endMm: stop.alongMm },
        bar,
        from: (stops[k] as { point: Vec3 }).point,
        to: stop.point,
        first: k === 0,
        last: k === stops.length - 2,
      }));
  });
}

/** The analysis model of the steel members (all, or those of `levelId`). */
export function buildAnalysisModel(doc: CadDocument, options: BuildOptions): SamModel {
  const bars = collectSteelBars(doc).filter((bar) => options.levelId === undefined || bar.levelId === options.levelId);
  const elements = getBuilding(doc).elements;
  const sameNode = (a: Vec3, b: Vec3): boolean => keyOf(a) === keyOf(b);
  const joints: Joint[] = jointsOf(bars, sameNode);
  const pieces = piecesOf(bars, options.splitAtJoints ? cutsByHost(joints) : new Map());
  const nodes: SamNode[] = [];
  const known = new Set<string>();
  for (const piece of pieces)
    for (const point of [piece.from, piece.to]) {
      const key = keyOf(point);
      if (known.has(key)) continue;
      known.add(key);
      nodes.push({ id: nodeIdOf(point), point });
    }
  const members: SamMember[] = pieces.map((piece) => {
    const element = elements[piece.bar.id];
    const whole = element?.category === 'member' ? centroidLinkScaled(1, element) : null;
    const t = (mm: number): number => (piece.bar.length > 0 ? mm / piece.bar.length : 0);
    const link = whole === null ? null : ([lerp(whole, t(piece.segment.startMm)), lerp(whole, t(piece.segment.endMm))] as const);
    return {
      ...(link === null ? {} : { link }),
      id: piece.segment.id,
      parent: piece.bar.id,
      nodes: [nodeIdOf(piece.from), nodeIdOf(piece.to)],
      section: token(piece.bar.profileName, 'unknown'),
      material: token(element?.category === 'member' ? element.material : '', 'unspecified'),
      releases: `${piece.first ? joint(piece.bar, 'start') : 'F'}${piece.last ? joint(piece.bar, 'end') : 'F'}`,
      role: piece.bar.role,
      sectionKnown: piece.bar.profile !== null,
    };
  });
  const columnEnds = new Set(
    bars.filter((bar) => bar.role === 'column').flatMap((bar) => [`${bar.id}|${keyOf(bar.start)}`, `${bar.id}|${keyOf(bar.end)}`]),
  );
  const supports: SamSupport[] = [];
  for (const piece of pieces) {
    const bar = piece.bar;
    if (bar.role !== 'column' || !piece.first) continue;
    const base = bar.start[2] <= bar.end[2] ? bar.start : bar.end;
    const key = keyOf(base);
    const stacked = bars.some((other) => other.id !== bar.id && other.role === 'column' && columnEnds.has(`${other.id}|${key}`));
    const onFirst = sameNode(piece.from, base);
    if (stacked || !onFirst) continue;
    supports.push({ node: nodeIdOf(base), member: piece.segment.id, dofs: bar.baseFixity === 'fixed' ? 'UX,UY,UZ,RX,RY,RZ' : 'UX,UY,UZ' });
  }
  const {
    loads,
    warnings: loadWarnings,
    withEmpty,
  } = options.includeLoads
    ? loadsOf(
        doc,
        bars,
        pieces.map((piece) => piece.segment),
        options.loads,
      )
    : { loads: [], warnings: [], withEmpty: false };
  const wind = options.includeLoads && options.loads.wind !== undefined;
  return {
    nodes,
    members,
    supports,
    loadCases: options.includeLoads
      ? [
          { id: 'G', name: 'permanent (catalogue mass + fireproofing, floors, equipment, pipes, trays)' },
          ...(withEmpty ? [{ id: 'E', name: 'permanent with equipment and pipes empty (replaces G in the uplift combination)' }] : []),
          { id: 'Q', name: 'imposed (floors)' },
          ...(wind ? [{ id: 'W', name: 'wind (project input)' }] : []),
        ]
      : [],
    loads,
    loadWarnings,
    combinations: options.includeLoads ? combinations(wind, options.loads.imposedPsi0, withEmpty) : [],
    unconnected: options.splitAtJoints ? [] : joints.map((entry) => ({ member: entry.member, end: entry.end, host: entry.host })),
    elements: bars.length,
  };
}

const num = (value: number): string => String(+value.toFixed(6) + 0);

/** The `llull-sam-1` text of a model: line oriented, `#` starts a comment, one record per line, single spaces. */
export function writeAnalysisModel(model: SamModel): string {
  const lines = ['# llull-sam-1', 'UNITS mm N'];
  for (const node of model.nodes) lines.push(`NODE ${node.id} ${node.point.map(num).join(' ')}`);
  for (const member of model.members)
    lines.push(`MEMBER ${member.id} ${member.nodes[0]} ${member.nodes[1]} ${member.section} ${member.material} ${member.releases}`);
  for (const member of model.members)
    if (member.link !== undefined) lines.push(`OFFSET ${member.id} ${[...member.link[0], ...member.link[1]].map(num).join(' ')}`);
  for (const support of model.supports) lines.push(`SUPPORT ${support.node} ${support.dofs}`);
  for (const loadCase of model.loadCases) lines.push(`LOADCASE ${loadCase.id} ${loadCase.name}`);
  for (const load of model.loads)
    lines.push(
      load.kind === 'udl'
        ? `LOAD ${load.caseId} member ${load.member} UDL ${load.direction} ${num(load.value)}${load.fromMm === undefined || load.toMm === undefined ? '' : ` ${num(load.fromMm)} ${num(load.toMm)}`}`
        : `LOAD ${load.caseId} member ${load.member} POINT ${load.direction} ${num(load.value)}${load.atMm === undefined ? '' : ` ${num(load.atMm)}`}`,
    );
  for (const combination of model.combinations)
    lines.push(`COMBINATION ${combination.id} ${combination.terms.map((term) => `${num(term.factor)} ${term.caseId}`).join(' ')}`);
  for (const gap of model.unconnected)
    lines.push(`# UNCONNECTED ${gap.member} ${gap.end} lies on ${gap.host} between its nodes: connect them in the analysis program`);
  return `${lines.join('\n')}\n`;
}
