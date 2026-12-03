/**
 * The instrument / cable-end tie as a `check_electrical` finding: an instrument that terminates a cable end should be on the equipment that end names. Commands keep it true when they write it
 * (import_instruments, update_from_electrical_reference), but renaming equipment tags does not follow cable ends, so a document can drift: it is reported, never a load refusal.
 */

import type { CadDocument } from '@core/model/types';
import { getBuilding } from '../../../building/model';
import type { ElectricalSlice } from '../model';
import type { Finding } from './finding';

export function instrumentEndFindings(doc: CadDocument, electrical: ElectricalSlice): Finding[] {
  const instruments = Object.values(electrical.instruments ?? {}).filter(
    (item) => item.cableId !== undefined && item.side !== undefined && item.equipmentId !== undefined,
  );
  if (instruments.length === 0) return [];
  const elements = getBuilding(doc).elements;
  const byMark = new Map<string, string>();
  for (const element of Object.values(elements)) if (element.category === 'equipment') byMark.set(element.mark, element.id);
  const findings: Finding[] = [];
  for (const instrument of instruments) {
    const cable = electrical.cables[instrument.cableId as string];
    const label = cable?.[instrument.side as 'from' | 'to'].equipment;
    if (label === undefined) continue;
    const named = Object.hasOwn(elements, label) && elements[label]?.category === 'equipment' ? label : byMark.get(label);
    if (named === undefined || named === instrument.equipmentId) continue;
    findings.push({
      code: 'ELC_INSTRUMENT_END',
      severity: 'warning',
      message: `instrument ${instrument.tag}: its cable ${cable?.tag ?? ''} ${instrument.side} end is on ${label}, not on the instrument equipment (renamed equipment? fix with import_cable_list / update_from_electrical_reference)`,
      ids: [instrument.id, instrument.cableId as string],
      detail: { tag: instrument.tag, end: label },
    });
  }
  return findings;
}
