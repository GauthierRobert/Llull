/** IFC export of equipment foundations (FR-S3P-15): every foundation an IfcFooting (PAD_FOOTING) extruded from its plan outline, rotated with the equipment, with `Pset_llullFoundation` (equipment tag, type, concrete volume, mass, mass ratio). */

import type { CadDocument } from '@core/model/types';
import {
  addPropertySet,
  extrusion,
  ifcReal,
  ifcString,
  placement,
  polygonProfile,
  shape,
  type Context,
} from '../../building/exchange/ifcStep';
import { concreteLevels, sizedFoundations } from './size';

export interface FoundationIfc {
  readonly productCount: number;
}

/** Appends the foundation footings of `doc` to the IFC being written, contained in `spatialParent`. */
export function exportFoundationProducts(
  context: Context,
  doc: CadDocument,
  parentPlacement: string,
  spatialParent: string,
): FoundationIfc {
  const products: string[] = [];
  const { writer, mm } = context;
  for (const sized of sizedFoundations(doc)) {
    const id = `efnd-${sized.element.id}`;
    const { bottom } = concreteLevels(sized, doc);
    const local = placement(
      context,
      parentPlacement,
      mm(sized.element.location[0]),
      mm(sized.element.location[1]),
      mm(bottom),
      sized.element.angle,
    );
    const solid = extrusion(context, polygonProfile(context, sized.outline), sized.record.heightMm);
    const ref = writer.add(
      `IFCFOOTING('${context.guid(id)}',$,${ifcString(`${sized.element.mark} foundation`)},$,${ifcString(sized.record.type)},${local},${shape(context, [solid])},${ifcString(id)},.PAD_FOOTING.)`,
    );
    addPropertySet(context, { id, ref }, 'Pset_llullFoundation', [
      `IFCPROPERTYSINGLEVALUE('Equipment','Equipment tag',IFCLABEL(${ifcString(sized.element.mark)}),$)`,
      `IFCPROPERTYSINGLEVALUE('FoundationType','Block, pedestal or octagon',IFCLABEL(${ifcString(sized.record.type)}),$)`,
      `IFCPROPERTYSINGLEVALUE('ConcreteVolume','m3',IFCREAL(${ifcReal(sized.volumeM3)}),$)`,
      `IFCPROPERTYSINGLEVALUE('ConcreteMass','kg',IFCREAL(${ifcReal(sized.massKg)}),$)`,
      `IFCPROPERTYSINGLEVALUE('MachineMass','kg',IFCREAL(${ifcReal(sized.machineKg)}),$)`,
      ...(sized.massRatio === null
        ? []
        : [`IFCPROPERTYSINGLEVALUE('MassRatio','Concrete mass / machine mass',IFCREAL(${ifcReal(sized.massRatio)}),$)`]),
      `IFCPROPERTYSINGLEVALUE('AnchorBolts','Count',IFCINTEGER(${sized.anchorBolts.length}),$)`,
    ]);
    products.push(ref);
  }
  if (products.length > 0)
    writer.add(
      `IFCRELCONTAINEDINSPATIALSTRUCTURE('${context.guid('rel:contains:foundations')}',$,$,$,(${products.join(',')}),${spatialParent})`,
    );
  return { productCount: products.length };
}
