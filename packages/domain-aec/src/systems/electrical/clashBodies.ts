/** Clash bodies of containment runs for `check_clashes`: one oriented box per straight segment and per bend chord, section = the run's cross-section (kind `solid`, group = run id). */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { add3, len3, scale3, sub3 } from '@lib/vec3';
import type { OrientedBox } from '../../industrial/clash/clashBoxes';
import type { ExternalBody } from '../../industrial/clash/clashSources';
import { sweepFrame } from '../../shared/mesh';
import { buildGraph } from './graph/containmentGraph';
import { TOUCH_TOLERANCE_MM } from './graph/junctions';
import { getElectrical } from './model';
import { sectionOf, widerLeg } from './route/entities';

function boxBetween(a: Vec3, b: Vec3, width: number, height: number): OrientedBox | null {
  const frame = sweepFrame(a, b);
  return frame === null
    ? null
    : { center: add3(a, scale3(sub3(b, a), 0.5)), axes: [frame.u, frame.v, frame.d], half: [width / 2, height / 2, frame.length / 2] };
}

export function electricalClashBodies(doc: CadDocument): readonly ExternalBody[] {
  const electrical = getElectrical(doc);
  if (electrical.runOrder.length === 0 || doc.units !== 'mm') return [];
  const graph = buildGraph(electrical);
  const bodies: ExternalBody[] = [];
  const connected = new Map<string, Set<string>>();
  const add = (key: string, other: string): void => {
    const set = connected.get(key);
    if (set === undefined) connected.set(key, new Set([other]));
    else set.add(other);
  };
  const near = (a: Vec3, b: Vec3): boolean => len3(sub3(a, b)) <= TOUCH_TOLERANCE_MM;
  /** The body of `runId` at one of its ends when `point` is that end. */
  const endBody = (runId: string, point: Vec3): string[] => {
    const geometry = graph.geometry.get(runId);
    if (geometry === undefined) return [];
    if (near(geometry.points[0] as Vec3, point)) return [`${runId}/seg-0`];
    return near(geometry.points.at(-1) as Vec3, point) ? [`${runId}/seg-${geometry.segments.length - 1}`] : [];
  };
  /** The bodies around the bend corner `index` of `runId` when `point` is that corner. */
  const cornerBodies = (runId: string, index: number, point: Vec3): string[] => {
    const geometry = graph.geometry.get(runId);
    if (geometry === undefined || !near(geometry.points[index] as Vec3, point)) return [];
    const bend = geometry.bends.find((candidate) => candidate.index === index);
    const chunks = bend === undefined ? [] : bend.arc.slice(1).map((_, k) => `${runId}/bend-${index}#${k}`);
    return [`${runId}/seg-${index - 1}`, `${runId}/seg-${index}`, ...chunks];
  };
  /** Only the bodies that touch at a junction or joint are exempt from each other: a branch that later crosses its host is still a clash. */
  const touching = (bodies: readonly string[]): void => {
    for (const a of bodies) for (const b of bodies) if (a.split('/')[0] !== b.split('/')[0]) add(a, b);
  };
  for (const junction of graph.junctions) {
    const [host, ...others] = junction.runIds as [string, ...string[]];
    const hostBodies = junction.interior
      ? [`${host}/seg-${junction.hostLeg}`]
      : junction.kind === 'angle' &&
          graph.geometry
            .get(host)
            ?.points.slice(1, -1)
            .some((vertex) => near(vertex, junction.point)) === true
        ? cornerBodies(host, junction.hostLeg, junction.point)
        : endBody(host, junction.point);
    touching([...hostBodies, ...others.flatMap((runId) => endBody(runId, junction.point))]);
  }
  for (const [key, partner] of graph.partners) {
    const runId = key.slice(0, key.lastIndexOf('|'));
    const geometry = graph.geometry.get(runId);
    const point = geometry === undefined ? undefined : key.endsWith('|start') ? geometry.points[0] : geometry.points.at(-1);
    if (point !== undefined) touching([...endBody(runId, point), ...endBody(partner.runId, point)]);
  }
  const legacy = new Map<string, string[]>();
  for (const [elementId, runIds] of Object.entries(electrical.converted))
    for (const runId of runIds) legacy.set(runId, [...(legacy.get(runId) ?? []), elementId]);
  for (const [runId, geometry] of graph.geometry) {
    const run = electrical.runs[runId];
    const spec = run === undefined ? undefined : electrical.specs[run.specId];
    if (run === undefined || spec === undefined) continue;
    const push = (id: string, a: Vec3, b: Vec3, leg: number): void => {
      const section = sectionOf(run, spec, leg);
      const box = section === null ? null : boxBetween(a, b, section.size[0], section.size[1]);
      if (box !== null)
        bodies.push({ id, kind: 'solid', box, group: runId, connectedTo: [...(connected.get(id) ?? []), ...(legacy.get(runId) ?? [])] });
    };
    for (const segment of geometry.segments) push(`${runId}/seg-${segment.leg}`, segment.bodyFrom, segment.bodyTo, segment.leg);
    for (const bend of geometry.bends)
      for (let k = 0; k + 1 < bend.arc.length; k++)
        push(`${runId}/bend-${bend.index}#${k}`, bend.arc[k] as Vec3, bend.arc[k + 1] as Vec3, bend.index - 1);
    for (const reducer of geometry.reducers)
      push(`${runId}/reducer-${reducer.index}`, reducer.from, reducer.to, widerLeg(run, spec, reducer.index));
  }
  return bodies;
}
