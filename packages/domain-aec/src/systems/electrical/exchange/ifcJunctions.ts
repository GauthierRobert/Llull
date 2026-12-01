/** IFC fitting of a junction between runs: IfcCableCarrierFitting TEE / CROSS (the host section swept over the host width, centred on the junction: schematic) or REDUCER (no body: the runs meet end to end). */

import type { Vec3 } from '@core/model/vectors';
import { add3, scale3, sub3 } from '@lib/vec3';
import {
  direction,
  ifcReal,
  ifcString,
  point3,
  polygonProfile,
  circleProfile,
  shape,
  type Context,
} from '../../../building/exchange/ifcStep';
import { unitVector } from '../../shared/linearRoute';
import type { ContainmentGraph } from '../graph/containmentGraph';
import type { Junction } from '../graph/junctions';
import type { ContainmentRun, ElectricalSlice } from '../model';
import { sectionOf } from '../route/entities';
import { sweepFrame } from '../../../shared/mesh';

const PREDEFINED: Readonly<Record<Junction['kind'], string>> = {
  tee: '.TEE.',
  cross: '.CROSS.',
  reducer: '.REDUCER.',
  angle: '.NOTDEFINED.',
};

export function junctionProduct(
  context: Context,
  electrical: ElectricalSlice,
  graph: ContainmentGraph,
  junction: Junction,
  placement: string,
): { ref: string } {
  const { writer } = context;
  const host = electrical.runs[junction.hostRunId] as ContainmentRun;
  const spec = electrical.specs[host.specId];
  const segment = graph.geometry.get(junction.hostRunId)?.segments[junction.hostLeg];
  const section = spec === undefined ? null : sectionOf(host, spec, junction.hostLeg);
  let body = '$';
  if (junction.kind !== 'reducer' && segment !== undefined && section !== null) {
    const axis = unitVector(sub3(segment.to, segment.from));
    const half = scale3(axis, section.size[0] / 2);
    const [a, b]: [Vec3, Vec3] = [sub3(junction.point, half), add3(junction.point, half)];
    const frame = sweepFrame(a, b);
    if (frame !== null) {
      const axes = writer.add(
        `IFCAXIS2PLACEMENT3D(${point3(context, a[0], a[1], a[2])},${direction(context, frame.d)},${direction(context, frame.u)})`,
      );
      const profile =
        host.type === 'conduit'
          ? circleProfile(context, section.size[0] / 2)
          : polygonProfile(
              context,
              section.outline.map(([x, y]) => [x, y]),
            );
      body = shape(context, [writer.add(`IFCEXTRUDEDAREASOLID(${profile},${axes},${context.zAxis},${ifcReal(frame.length)})`)]);
    }
  }
  const id = `${[...junction.runIds].sort().join('+')}/${junction.kind}@${junction.point.map((v) => v.toFixed(2)).join(',')}`;
  const ref = writer.add(
    `IFCCABLECARRIERFITTING('${context.guid(id)}',$,${ifcString(id)},${ifcString(`${junction.kind} ${junction.runIds.join(' + ')}`)},${ifcString(junction.kind)},${placement},${body},${ifcString(id)},${PREDEFINED[junction.kind]})`,
  );
  return { ref };
}
