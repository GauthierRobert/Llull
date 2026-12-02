/**
 * Clash bodies of sized duct runs for `check_clashes` / the interference check: one oriented box per straight segment, elbow chord and inline component (kind
 * `solid` = the `physical` aspect = the sheet, group = run id); an insulated run adds one `envelope` box per segment and elbow chord grown by the insulation
 * thickness (the `insulation` aspect of the interference plugin).
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { add3, scale3, sub3 } from '@lib/vec3';
import type { OrientedBox } from '../../industrial/clash/clashBoxes';
import type { ExternalBody } from '../../industrial/clash/clashSources';
import { sweepFrame } from '../../shared/mesh';
import { resolveServicePort } from '../ports/model';
import { coveringRows, outerSize } from './flow/covering';
import { sectionSize } from './flow/section';
import { getHvac } from './model';
import { buildNetwork, type RunNode } from './network/network';
import { pointAlong } from './route/geometry';

function boxBetween(a: Vec3, b: Vec3, width: number, height: number): OrientedBox | null {
  const frame = sweepFrame(a, b);
  return frame === null
    ? null
    : { center: add3(a, scale3(sub3(b, a), 0.5)), axes: [frame.u, frame.v, frame.d], half: [width / 2, height / 2, frame.length / 2] };
}

/** What the first body of a run touches by design: the equipment of its start port, or the parent body at the junction. */
function startConnections(doc: CadDocument, node: RunNode, parent: RunNode | undefined): string[] {
  const from = node.run.from;
  if (from.kind === 'port') {
    const port = resolveServicePort(doc, from.portId);
    return port === null ? [] : [port.equipmentId];
  }
  if (from.kind !== 'run' || parent === undefined) return [];
  const leg = pointAlong(parent.geometry, from.atMm).leg;
  const elbow = parent.geometry.elbows.find((candidate) => Math.abs(candidate.atMm - from.atMm) < 1e-6);
  const ids = [`${parent.run.id}/seg-${leg}`, ...(elbow === undefined ? [] : [`${parent.run.id}/elbow-${elbow.index}`])];
  return [...ids, ...ids.map((id) => id.replace('/', '/ins-'))];
}

export function hvacClashBodies(doc: CadDocument): readonly ExternalBody[] {
  const hvac = getHvac(doc);
  if (hvac.runOrder.length === 0 || doc.units !== 'mm') return [];
  const bodies: ExternalBody[] = [];
  for (const systemId of hvac.systemOrder) {
    const network = buildNetwork(hvac, systemId);
    for (const node of network.nodes.values()) {
      const { run, geometry } = node;
      if (run.section === 'auto') continue;
      const [width, height] = sectionSize(run.section);
      const covering = coveringRows(run, node.spec);
      const insulation = typeof covering === 'string' ? undefined : covering.insulation;
      const insulationMm = insulation === undefined ? 0 : insulation.thicknessMm;
      const [envelopeWidth, envelopeHeight] = outerSize(run.section, insulationMm);
      const parent = node.parent === undefined ? undefined : network.nodes.get(node.parent.runId);
      const first = startConnections(doc, node, parent);
      const endPort = run.toPortId === undefined ? null : resolveServicePort(doc, run.toPortId);
      const last = geometry.segments.length - 1;
      const push = (id: string, a: Vec3, b: Vec3, connectedTo: string[], scale = 1): void => {
        const box = boxBetween(a, b, width * scale, height * scale);
        if (box !== null) bodies.push({ id, kind: 'solid', box, group: run.id, connectedTo });
      };
      const envelope = (id: string, a: Vec3, b: Vec3, connectedTo: string[]): void => {
        const box = insulationMm > 0 ? boxBetween(a, b, envelopeWidth, envelopeHeight) : null;
        if (box !== null) bodies.push({ id, kind: 'envelope', box, group: run.id, connectedTo });
      };
      for (const segment of geometry.segments) {
        envelope(`${run.id}/ins-seg-${segment.leg}`, segment.bodyFrom, segment.bodyTo, [
          ...(segment.leg === 0 ? first : []),
          ...(segment.leg === last && endPort !== null ? [endPort.equipmentId] : []),
        ]);
        push(`${run.id}/seg-${segment.leg}`, segment.bodyFrom, segment.bodyTo, [
          ...(segment.leg === 0 ? first : []),
          ...(segment.leg === last && endPort !== null ? [endPort.equipmentId] : []),
        ]);
      }
      for (const elbow of geometry.elbows)
        for (let k = 0; k + 1 < elbow.arc.length; k++) {
          envelope(`${run.id}/ins-elbow-${elbow.index}#${k}`, elbow.arc[k] as Vec3, elbow.arc[k + 1] as Vec3, []);
          push(`${run.id}/elbow-${elbow.index}#${k}`, elbow.arc[k] as Vec3, elbow.arc[k + 1] as Vec3, []);
        }
      for (const component of node.components) {
        const at = pointAlong(geometry, component.atMm);
        const half = scale3(at.direction, component.lengthMm / 2);
        push(`${run.id}/comp-${component.id}`, sub3(at.point, half), add3(at.point, half), [], 1.2);
      }
    }
  }
  return bodies;
}
