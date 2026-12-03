/**
 * IFC export of pipe taps (FR-S3P-21, FR-S3P-45): one IfcPipeSegment (RIGIDSEGMENT, ObjectType TAP) per tap, the stub from the host surface to the port face as a round extrusion of the nominal
 * size, contained in the building, with `Pset_llullPipeTap` (tag, purpose, DN, end type, stub length). The tap is a stub of its own: it is not connected to a port of the host here.
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { sub3 } from '@lib/vec3';
import {
  addPropertySet,
  circleProfile,
  extrusion,
  framePlacement,
  ifcReal,
  ifcString,
  shape,
  type Context,
} from '../../building/exchange/ifcStep';
import { getPiping } from './model';

const labelOf = (name: string, value: string): string => `IFCPROPERTYSINGLEVALUE('${name}',$,IFCLABEL(${ifcString(value)}),$)`;

/** The reference direction perpendicular to `axis` (any one: the stub is round). */
const referenceFor = (axis: Vec3): Vec3 => (Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]);

/** Writes the tap stubs; returns how many products were written. */
export function writeTapStubs(context: Context, doc: CadDocument, buildingPlacement: string, buildingRef: string): number {
  if (doc.units !== 'mm') return 0;
  const piping = getPiping(doc);
  const refs: string[] = [];
  for (const id of piping.tieInOrder) {
    const tieIn = piping.tieIns[id];
    const tap = tieIn?.tap;
    if (tieIn === undefined || tap === undefined) continue;
    const axis = sub3(tieIn.port.position, tap.surface);
    const length = Math.hypot(axis[0], axis[1], axis[2]);
    if (!(length > 0)) continue;
    const unit: Vec3 = [axis[0] / length, axis[1] / length, axis[2] / length];
    const local = framePlacement(context, buildingPlacement, tap.surface, unit, referenceFor(unit));
    const solid = extrusion(context, circleProfile(context, tieIn.port.dn / 2), length);
    const ref = context.writer.add(
      `IFCPIPESEGMENT('${context.guid(`${id}:tap`)}',$,${ifcString(tieIn.tag)},$,${ifcString('TAP')},${local},${shape(context, [solid])},${ifcString(id)},.RIGIDSEGMENT.)`,
    );
    addPropertySet(context, { id, ref }, 'Pset_llullPipeTap', [
      labelOf('Purpose', tap.purpose),
      labelOf('EndType', tieIn.port.endType),
      `IFCPROPERTYSINGLEVALUE('DN',$,IFCINTEGER(${tieIn.port.dn}),$)`,
      `IFCPROPERTYSINGLEVALUE('StubMm',$,IFCLENGTHMEASURE(${ifcReal(tap.stubMm)}),$)`,
    ]);
    refs.push(ref);
  }
  if (refs.length > 0)
    context.writer.add(
      `IFCRELCONTAINEDINSPATIALSTRUCTURE('${context.guid('rel:contains:taps')}',$,$,$,(${refs.join(',')}),${buildingRef})`,
    );
  return refs.length;
}
