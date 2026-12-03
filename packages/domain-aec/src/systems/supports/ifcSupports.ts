/**
 * IFC export of placed support assemblies and trapezes (FR-S3P-45): one IfcBuildingElementProxy (ObjectType PIPESUPPORT, tessellated body = the derived `<id>/body` mesh) per resolved support,
 * contained in the building, with `Pset_llullSupportAssembly` (mark, assembly, run, distance along the run). Unresolved supports have no body and are not written.
 */

import type { CadDocument } from '@core/model/types';
import { addPropertySet, ifcReal, ifcString, shape, triangulatedFaceSet, type Context } from '../../building/exchange/ifcStep';
import { getSupports } from './model';

const labelOf = (name: string, value: string): string => `IFCPROPERTYSINGLEVALUE('${name}',$,IFCLABEL(${ifcString(value)}),$)`;

/** Writes the support bodies; returns how many products were written. */
export function writeSupportAssemblies(context: Context, doc: CadDocument, buildingPlacement: string, buildingRef: string): number {
  if (doc.units !== 'mm') return 0;
  const supports = getSupports(doc);
  const refs: string[] = [];
  const emit = (id: string, mark: string, objectType: string, properties: string[]): void => {
    const body = doc.entities[`${id}/body`];
    if (body?.kind !== 'mesh') return;
    const ref = context.writer.add(
      `IFCBUILDINGELEMENTPROXY('${context.guid(`${id}:support`)}',$,${ifcString(mark)},$,${ifcString('PIPESUPPORT')},${buildingPlacement},${shape(context, [triangulatedFaceSet(context, body.mesh)], 'Tessellation')},${ifcString(id)},.ELEMENT.)`,
    );
    addPropertySet(context, { id, ref }, 'Pset_llullSupportAssembly', [labelOf('Mark', mark), labelOf('Type', objectType), ...properties]);
    refs.push(ref);
  };
  for (const id of supports.supportOrder) {
    const support = supports.supports[id];
    if (support === undefined) continue;
    emit(id, support.mark, 'support', [
      labelOf('Assembly', support.byRule ? 'byRule' : (support.assemblyId ?? 'byRule')),
      labelOf('Run', support.runId),
      `IFCPROPERTYSINGLEVALUE('AlongMm',$,IFCLENGTHMEASURE(${ifcReal(support.alongMm)}),$)`,
    ]);
  }
  for (const id of supports.trapezeOrder) {
    const trapeze = supports.trapezes[id];
    if (trapeze !== undefined)
      emit(id, trapeze.mark, 'trapeze', [
        labelOf('Strut', trapeze.strut),
        `IFCPROPERTYSINGLEVALUE('SpanMm',$,IFCLENGTHMEASURE(${ifcReal(trapeze.spanMm)}),$)`,
      ]);
  }
  for (const id of supports.designedOrder) {
    const designed = supports.designed[id];
    if (designed !== undefined)
      emit(id, designed.mark, 'designed', [
        labelOf('Assembly', `designed ${designed.frame}`),
        labelOf('Run', designed.runId),
        labelOf('Section', designed.section),
        `IFCPROPERTYSINGLEVALUE('AlongMm',$,IFCLENGTHMEASURE(${ifcReal(designed.alongMm)}),$)`,
      ]);
  }
  if (refs.length > 0)
    context.writer.add(
      `IFCRELCONTAINEDINSPATIALSTRUCTURE('${context.guid('rel:contains:supports')}',$,$,$,(${refs.join(',')}),${buildingRef})`,
    );
  return refs.length;
}
