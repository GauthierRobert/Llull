/**
 * IFC trenches (FR-S3P-49 / TECHNICAL_SPEC §7.1): one IfcEarthworksCut (PredefinedType TRENCH) per trench in IFC4X3, one IfcBuildingElementProxy (ObjectType TRENCH, the documented proxy: IFC4 has no earthworks entity) in IFC4,
 * contained in the building, whose body is one extruded trapezoid per chord of the path (the section at the mean depth: bottom width, side slope, depth; bottom following the invert). Pset_llullTrench carries the
 * section, inverts, ground, cover and the quantities (excavation, backfill, concrete) in mm / m3.
 * @invariant pure; same document -> same entities in civil order
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { sub3 } from '@lib/vec3';
import { toMm } from '@core/model/units';
import {
  addPropertySet,
  direction,
  framePlacement,
  ifcReal,
  ifcString,
  point3,
  polygonProfile,
  shape,
  type Context,
} from '../../building/exchange/ifcStep';
import { civilObjectsOf, getCivil } from '../model';
import { groundOf, trenchQuantities, trenchStations } from './geometry';

const labelOf = (name: string, value: string): string => `IFCPROPERTYSINGLEVALUE('${name}',$,IFCLABEL(${ifcString(value)}),$)`;
const lengthOf = (name: string, value: number): string => `IFCPROPERTYSINGLEVALUE('${name}',$,IFCLENGTHMEASURE(${ifcReal(value)}),$)`;
const volumeOf = (name: string, value: number): string => `IFCPROPERTYSINGLEVALUE('${name}',$,IFCVOLUMEMEASURE(${ifcReal(value)}),$)`;

/** Writes the trenches; returns how many products were written. */
export function writeTrenches(context: Context, doc: CadDocument, buildingPlacement: string, buildingRef: string, x3: boolean): number {
  const civil = getCivil(doc);
  const trenches = civilObjectsOf(civil, 'trench');
  if (trenches.length === 0) return 0;
  const { writer } = context;
  const refs: string[] = [];
  for (const trench of trenches) {
    const ground = groundOf(civil, trench);
    const stations = trenchStations(trench, ground);
    const items: string[] = [];
    for (let k = 0; k + 1 < stations.length; k++) {
      const [from, to] = [stations[k], stations[k + 1]];
      if (from === undefined || to === undefined) continue;
      const [a, b]: [Vec3, Vec3] = [
        [toMm(doc, from.point[0]), toMm(doc, from.point[1]), toMm(doc, from.invert)],
        [toMm(doc, to.point[0]), toMm(doc, to.point[1]), toMm(doc, to.invert)],
      ];
      const axis = sub3(b, a);
      const length = Math.hypot(axis[0], axis[1], axis[2]);
      if (!(length > 0)) continue;
      const along: Vec3 = [axis[0] / length, axis[1] / length, axis[2] / length];
      const side: Vec3 = [-along[1], along[0], 0];
      const sideLength = Math.hypot(side[0], side[1]);
      if (!(sideLength > 1e-12)) continue;
      const depth = toMm(doc, (from.depth + to.depth) / 2);
      const bottomHalf = toMm(doc, trench.section.bottomWidth) / 2;
      const topHalf = bottomHalf + trench.section.sideSlope * depth;
      const profile = polygonProfile(context, [
        [-bottomHalf, 0],
        [bottomHalf, 0],
        [topHalf, depth],
        [-topHalf, depth],
      ]);
      const axes = writer.add(
        `IFCAXIS2PLACEMENT3D(${point3(context, a[0], a[1], a[2])},${direction(context, along)},${direction(context, [side[0] / sideLength, side[1] / sideLength, 0])})`,
      );
      items.push(writer.add(`IFCEXTRUDEDAREASOLID(${profile},${axes},${context.zAxis},${ifcReal(length)})`));
    }
    if (items.length === 0) continue;
    const placement = framePlacement(context, buildingPlacement, [0, 0, 0], [0, 0, 1], [1, 0, 0]);
    const product = writer.add(
      `${x3 ? 'IFCEARTHWORKSCUT' : 'IFCBUILDINGELEMENTPROXY'}('${context.guid(`${trench.id}:trench`)}',$,${ifcString(trench.name)},$,${ifcString('TRENCH')},${placement},${shape(context, items)},${ifcString(trench.id)},${x3 ? '.TRENCH.' : '.USERDEFINED.'})`,
    );
    refs.push(product);
    const q = trenchQuantities(trench, ground);
    const scale = toMm(doc, 1);
    const cube = scale * scale * scale;
    addPropertySet(context, { id: trench.id, ref: product }, 'Pset_llullTrench', [
      labelOf('Section', trench.section.type),
      lengthOf('BottomWidthMm', trench.section.bottomWidth * scale),
      `IFCPROPERTYSINGLEVALUE('SideSlope',$,IFCREAL(${ifcReal(trench.section.sideSlope)}),$)`,
      lengthOf('StartInvertMm', trench.startInvert * scale),
      lengthOf('EndInvertMm', trench.endInvert * scale),
      ...(stations[0] === undefined ? [] : [lengthOf('GroundElevationMm', stations[0].ground * scale)]),
      lengthOf('LengthMm', q.length * scale),
      volumeOf('ExcavationMm3', q.excavation * cube),
      volumeOf('BackfillMm3', q.backfill * cube),
      volumeOf('ConcreteMm3', q.concrete * cube),
      ...(q.startCover === null || q.endCover === null
        ? []
        : [lengthOf('StartCoverMm', q.startCover * scale), lengthOf('EndCoverMm', q.endCover * scale)]),
    ]);
  }
  if (refs.length > 0)
    writer.add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${context.guid('rel:contains:trenches')}',$,$,$,(${refs.join(',')}),${buildingRef})`);
  return refs.length;
}
