/**
 * Chains of legacy cable trays for convert_cable_tray: trays whose ends meet two at a time (same width, height and class) become one polyline, so the spec bend is
 * placed at the corner a legacy model builds from two trays; collinear joins merge into one leg. Three or more ends at a point stay separate runs (tee / cross rules).
 */

import type { Vec3 } from '@core/model/vectors';
import { appendAll } from '@lib/appendAll';
import { len3, sub3 } from '@lib/vec3';
import { pointKey } from '../graph/junctions';
import { directionLabel, keptIndices, unitVector } from '../../shared/linearRoute';
import type { RunLeg, SegregationClass } from '../model';

export interface PreparedTray {
  readonly id: string;
  /** World points, mm. */
  readonly points: readonly Vec3[];
  readonly widthMm: number;
  readonly heightMm: number;
  readonly className: SegregationClass;
}

export interface TrayChain {
  readonly ids: readonly string[];
  readonly start: Vec3;
  readonly legs: readonly RunLeg[];
  readonly widthMm: number;
  readonly className: SegregationClass;
}

type End = 'start' | 'end';
interface Link {
  readonly index: number;
  readonly end: End;
}

const compatible = (a: PreparedTray, b: PreparedTray): boolean =>
  a.widthMm === b.widthMm && a.heightMm === b.heightMm && a.className === b.className;

const opposite = (end: End): End => (end === 'start' ? 'end' : 'start');

/** The links between tray ends that meet exactly two at a time: `<index>|<end>` -> the other tray end. */
function linksOf(trays: readonly PreparedTray[]): Map<string, Link> {
  const byPoint = new Map<string, Array<{ index: number; end: End }>>();
  trays.forEach((tray, index) => {
    for (const [end, point] of [
      ['start', tray.points[0]],
      ['end', tray.points.at(-1)],
    ] as const) {
      const key = pointKey(point as Vec3);
      const list = byPoint.get(key);
      if (list === undefined) byPoint.set(key, [{ index, end }]);
      else list.push({ index, end });
    }
  });
  const links = new Map<string, Link>();
  for (const group of byPoint.values()) {
    const [a, b] = group;
    if (group.length !== 2 || a === undefined || b === undefined || a.index === b.index) continue;
    if (!compatible(trays[a.index] as PreparedTray, trays[b.index] as PreparedTray)) continue;
    links.set(`${a.index}|${a.end}`, b);
    links.set(`${b.index}|${b.end}`, a);
  }
  return links;
}

function legsOf(points: readonly Vec3[]): { start: Vec3; legs: RunLeg[] } {
  const kept = keptIndices(points).map((index) => points[index] as Vec3);
  return {
    start: kept[0] as Vec3,
    legs: kept
      .slice(1)
      .map((point, k) => ({
        direction: directionLabel(unitVector(sub3(point, kept[k] as Vec3))),
        length: len3(sub3(point, kept[k] as Vec3)),
      })),
  };
}

export function chainTrays(trays: readonly PreparedTray[]): TrayChain[] {
  const links = linksOf(trays);
  const visited = new Set<number>();
  const chains: TrayChain[] = [];
  const walk = (first: number, from: End): void => {
    const ids: string[] = [];
    const points: Vec3[] = [];
    let [index, entry]: [number, End] = [first, from];
    for (;;) {
      visited.add(index);
      const tray = trays[index] as PreparedTray;
      ids.push(tray.id);
      const oriented = entry === 'start' ? tray.points : [...tray.points].reverse();
      appendAll(points, points.length === 0 ? oriented : oriented.slice(1));
      const next = links.get(`${index}|${opposite(entry)}`);
      if (next === undefined || visited.has(next.index)) break;
      [index, entry] = [next.index, next.end];
    }
    const first0 = trays[first] as PreparedTray;
    chains.push({ ids, ...legsOf(points), widthMm: first0.widthMm, className: first0.className });
  };
  trays.forEach((_, index) => {
    if (visited.has(index)) return;
    if (!links.has(`${index}|start`)) walk(index, 'start');
    else if (!links.has(`${index}|end`)) walk(index, 'end');
  });
  trays.forEach((_, index) => {
    if (!visited.has(index)) walk(index, 'start');
  });
  return chains;
}
