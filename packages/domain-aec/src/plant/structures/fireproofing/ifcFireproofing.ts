/**
 * IFC4 coverings of fireproofed hosts (FR-S3P-17, TR-S3P-07 / §7.1): one IfcCovering (PredefinedType WRAPPING) per record whose host was exported, related to the host product by
 * IfcRelCoversBldgElements, with Pset_llullFireproofing (type, thickness, rating, zone, quantities). Coverings carry no geometry of their own (the HVAC covering precedent).
 * @invariant pure; same records -> same entities in record order; a record whose host has no product is skipped
 */

import type { CadDocument } from '@core/model/types';
import { addPropertySet, ifcReal, ifcString, type Context } from '../../../building/exchange/ifcStep';
import { measureFireproofing } from './measure';
import { fireproofingRecords, getFireproofing } from './model';

/** Writes the coverings; returns how many IfcCovering entities were written. */
export function writeFireproofing(context: Context, doc: CadDocument, productRefs: ReadonlyMap<string, string>): number {
  if (doc.units !== 'mm') return 0;
  const { writer } = context;
  let count = 0;
  for (const record of fireproofingRecords(getFireproofing(doc))) {
    const host = productRefs.get(record.hostId);
    const measured = measureFireproofing(doc, record);
    if (host === undefined || !measured.ok) continue;
    const { measure } = measured;
    const ref = writer.add(
      `IFCCOVERING('${context.guid(`${record.id}:covering`)}',$,${ifcString(`Fireproofing ${record.type} ${record.thicknessMm} mm`)},$,${ifcString('FIREPROOFING')},$,$,${ifcString(record.id)},.WRAPPING.)`,
    );
    writer.add(`IFCRELCOVERSBLDGELEMENTS('${context.guid(`${record.id}:covers`)}',$,$,$,${host},(${ref}))`);
    addPropertySet(context, { id: record.id, ref }, 'Pset_llullFireproofing', [
      `IFCPROPERTYSINGLEVALUE('Type',$,IFCLABEL(${ifcString(record.type)}),$)`,
      `IFCPROPERTYSINGLEVALUE('Condition',$,IFCLABEL(${ifcString(record.condition)}),$)`,
      `IFCPROPERTYSINGLEVALUE('ThicknessMm',$,IFCLENGTHMEASURE(${ifcReal(record.thicknessMm)}),$)`,
      `IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL(${ifcString(record.rating ?? '')}),$)`,
      `IFCPROPERTYSINGLEVALUE('FireproofedLengthMm',$,IFCLENGTHMEASURE(${ifcReal(measure.fireproofedLengthMm)}),$)`,
      `IFCPROPERTYSINGLEVALUE('VolumeM3',$,IFCVOLUMEMEASURE(${ifcReal(measure.volumeM3)}),$)`,
      `IFCPROPERTYSINGLEVALUE('MassKg',$,IFCMASSMEASURE(${ifcReal(measure.massKg)}),$)`,
    ]);
    count += 1;
  }
  return count;
}
