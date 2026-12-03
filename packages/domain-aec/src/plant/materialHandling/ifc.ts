/**
 * IFC export of conveyors and chutes (gap 12 S3P-CIV-03): IFC4 has no conveyor entity (IfcTransportElement has no CONVEYOR type), so every conveyor and chute is an IfcBuildingElementProxy (ObjectType BELT_CONVEYOR /
 * TRANSFER_CHUTE, USERDEFINED), contained in the building, whose body is one extruded rectangle per chord of the structure / stream. `Pset_llullBeltConveyor` carries belt width, trough angle, speed, path length,
 * capacity and material; `Pset_llullTransferChute` the drop, impact angle and landing offset.
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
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
import { analyse, analyseChute } from './analysis';
import { chutesOf, conveyorsOf, getMaterialHandling } from './model';

const real = (name: string, value: number): string => `IFCPROPERTYSINGLEVALUE('${name}',$,IFCREAL(${ifcReal(value)}),$)`;
const label = (name: string, value: string): string => `IFCPROPERTYSINGLEVALUE('${name}',$,IFCLABEL(${ifcString(value)}),$)`;

/** The extruded rectangle (across x up section) of the chord a -> b, or null for a degenerate chord. */
function chordSolid(context: Context, a: Vec3, b: Vec3, across: number, down: number, up: number): string | null {
  const delta: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const length = Math.hypot(delta[0], delta[1], delta[2]);
  if (!(length > 1e-9)) return null;
  const d: Vec3 = [delta[0] / length, delta[1] / length, delta[2] / length];
  const reference: Vec3 = Math.abs(d[2]) > 0.999 ? [1, 0, 0] : [0, 0, 1];
  const dot = reference[0] * d[0] + reference[1] * d[1] + reference[2] * d[2];
  const rawUp: Vec3 = [reference[0] - d[0] * dot, reference[1] - d[1] * dot, reference[2] - d[2] * dot];
  const upLength = Math.hypot(rawUp[0], rawUp[1], rawUp[2]) || 1;
  const upDirection: Vec3 = [rawUp[0] / upLength, rawUp[1] / upLength, rawUp[2] / upLength];
  const side: Vec3 = [
    upDirection[1] * d[2] - upDirection[2] * d[1],
    upDirection[2] * d[0] - upDirection[0] * d[2],
    upDirection[0] * d[1] - upDirection[1] * d[0],
  ];
  const profile = polygonProfile(context, [
    [-across / 2, -down],
    [across / 2, -down],
    [across / 2, up],
    [-across / 2, up],
  ]);
  const axes = context.writer.add(
    `IFCAXIS2PLACEMENT3D(${point3(context, a[0], a[1], a[2])},${direction(context, d)},${direction(context, side)})`,
  );
  return context.writer.add(`IFCEXTRUDEDAREASOLID(${profile},${axes},${context.zAxis},${ifcReal(length)})`);
}

/** Appends the conveyors and chutes of `doc`; returns how many products were written. */
export function writeMaterialHandling(context: Context, doc: CadDocument, buildingPlacement: string, buildingRef: string): number {
  if (doc.units !== 'mm') return 0;
  const slice = getMaterialHandling(doc);
  const { writer } = context;
  const refs: string[] = [];
  const product = (id: string, name: string, type: string, items: string[]): string => {
    const placement = framePlacement(context, buildingPlacement, [0, 0, 0], [0, 0, 1], [1, 0, 0]);
    return writer.add(
      `IFCBUILDINGELEMENTPROXY('${context.guid(`${id}:conveyor`)}',$,${ifcString(name)},$,${ifcString(type)},${placement},${shape(context, items)},${ifcString(id)},.USERDEFINED.)`,
    );
  };
  for (const record of conveyorsOf(slice)) {
    const analysis = analyse(record);
    if ('problem' in analysis) continue;
    const stations = analysis.path.stations;
    const items: string[] = [];
    for (let k = 0; k + 1 < stations.length; k++) {
      const solid = chordSolid(
        context,
        (stations[k] as { point: Vec3 }).point,
        (stations[k + 1] as { point: Vec3 }).point,
        record.beltWidthMm + 300,
        400,
        analysis.section.troughDepthMm,
      );
      if (solid !== null) items.push(solid);
    }
    if (items.length === 0) continue;
    const ref = product(record.id, `Belt conveyor ${record.mark}`, 'BELT_CONVEYOR', items);
    addPropertySet(context, { id: record.id, ref }, 'Pset_llullBeltConveyor', [
      real('BeltWidthMm', record.beltWidthMm),
      real('TroughAngleDeg', record.troughDeg),
      real('BeltSpeedMs', record.beltSpeedMs),
      real('PathLengthMm', analysis.path.lengthMm),
      real('RiseMm', analysis.path.riseMm),
      real('CapacityTph', analysis.capacity.tph),
      real('DriveKw', record.driveKw),
      label('Material', record.material),
    ]);
    refs.push(ref);
  }
  for (const chute of chutesOf(slice)) {
    const analysis = analyseChute(slice, chute);
    if ('problem' in analysis) continue;
    const items: string[] = [];
    for (let k = 0; k + 1 < analysis.stream.length; k++) {
      const solid = chordSolid(
        context,
        analysis.stream[k] as Vec3,
        analysis.stream[k + 1] as Vec3,
        chute.widthMm,
        chute.depthMm / 2,
        chute.depthMm / 2,
      );
      if (solid !== null) items.push(solid);
    }
    if (items.length === 0) continue;
    const ref = product(chute.id, `Transfer chute ${chute.mark}`, 'TRANSFER_CHUTE', items);
    addPropertySet(context, { id: chute.id, ref }, 'Pset_llullTransferChute', [
      real('DropMm', analysis.dropMm),
      real('ImpactAngleDeg', analysis.impactDeg),
      real('LandingOffsetMm', analysis.offsetMm),
      real('WidthMm', chute.widthMm),
    ]);
    refs.push(ref);
  }
  if (refs.length > 0)
    writer.add(
      `IFCRELCONTAINEDINSPATIALSTRUCTURE('${context.guid('rel:contains:material-handling')}',$,$,$,(${refs.join(',')}),${buildingRef})`,
    );
  return refs.length;
}
