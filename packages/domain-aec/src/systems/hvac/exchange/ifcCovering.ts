/**
 * IFC4 coverings of insulated / lined duct runs (TR-HVC-12): each duct segment and fitting of a run with an insulation row gets an IfcCovering
 * (INSULATION) related by IfcRelCoversBldgElements, a lining row an IfcCovering (USERDEFINED, ObjectType LINING); the row's material and thickness travel as an
 * IfcMaterialLayerSet associated to its coverings (IfcRelAssociatesMaterial) and as Pset_llullHvacCovering. Coverings carry no geometry of their own.
 * @invariant pure; same rows -> same entities in the same order
 */

import { addPropertySet, ifcReal, ifcString, type Context } from '../../../building/exchange/ifcStep';
import { coveringRows } from '../flow/covering';
import type { DuctRun, HvacCovering, HvacSpec } from '../model';

export interface CoverTarget {
  /** STEP reference of the covered duct segment / fitting. */
  readonly ref: string;
  /** Id of the covered product (guid seed). */
  readonly id: string;
  readonly run: DuctRun;
  readonly spec: HvacSpec;
}

const PREDEFINED: Readonly<Record<HvacCovering['kind'], string>> = { insulation: '.INSULATION.', lining: '.USERDEFINED.' };

/** Writes the coverings of `targets`; returns how many IfcCovering entities were written. */
export function writeCoverings(context: Context, targets: readonly CoverTarget[]): number {
  const { writer } = context;
  const byRow = new Map<string, { row: HvacCovering; refs: string[] }>();
  let count = 0;
  for (const target of targets) {
    const rows = coveringRows(target.run, target.spec);
    if (typeof rows === 'string') continue;
    for (const row of [rows.insulation, rows.lining]) {
      if (row === undefined) continue;
      const id = `${target.id}:${row.kind}`;
      const ref = writer.add(
        `IFCCOVERING('${context.guid(id)}',$,${ifcString(`${row.kind} ${row.material}`)},$,${ifcString(row.kind.toUpperCase())},$,$,${ifcString(row.id)},${PREDEFINED[row.kind]})`,
      );
      writer.add(`IFCRELCOVERSBLDGELEMENTS('${context.guid(`${id}:covers`)}',$,$,$,${target.ref},(${ref}))`);
      addPropertySet(context, { id, ref }, 'Pset_llullHvacCovering', [
        `IFCPROPERTYSINGLEVALUE('Kind',$,IFCLABEL(${ifcString(row.kind)}),$)`,
        `IFCPROPERTYSINGLEVALUE('Material',$,IFCLABEL(${ifcString(row.material)}),$)`,
        `IFCPROPERTYSINGLEVALUE('ThicknessMm',$,IFCLENGTHMEASURE(${ifcReal(row.thicknessMm)}),$)`,
        ...(row.roughnessMm === undefined
          ? []
          : [`IFCPROPERTYSINGLEVALUE('RoughnessMm',$,IFCLENGTHMEASURE(${ifcReal(row.roughnessMm)}),$)`]),
        ...(row.source === undefined ? [] : [`IFCPROPERTYSINGLEVALUE('Source',$,IFCTEXT(${ifcString(row.source)}),$)`]),
      ]);
      const key = `${target.spec.id}/${row.id}`;
      byRow.set(key, { row, refs: [...(byRow.get(key)?.refs ?? []), ref] });
      count += 1;
    }
  }
  for (const [key, { row, refs }] of byRow) {
    const material = writer.add(`IFCMATERIAL(${ifcString(row.material)},$,$)`);
    const layer = writer.add(`IFCMATERIALLAYER(${material},${ifcReal(row.thicknessMm)},$,${ifcString(row.id)},$,${ifcString(row.kind)},$)`);
    const set = writer.add(`IFCMATERIALLAYERSET((${layer}),${ifcString(`${row.kind} ${row.id}`)},$)`);
    writer.add(`IFCRELASSOCIATESMATERIAL('${context.guid(`hvac:covering-material:${key}`)}',$,$,$,(${refs.join(',')}),${set})`);
  }
  return count;
}
