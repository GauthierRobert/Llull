import type { CadDocument } from '@core/model/types';
import { getBuilding } from '../../building/model';
import type { InterferenceRecord } from './model';

/** Display name of an owning object: its mark when it has one, else its id. */
export function objectLabel(doc: CadDocument, id: string): string {
  const mark = getBuilding(doc).elements[id]?.mark;
  return mark !== undefined && mark !== '' ? `${mark} (${id})` : id;
}

/** `P-301 (el-1) × member (el-2) [severe, physical/physical]`. */
export function recordLabel(doc: CadDocument, record: InterferenceRecord): string {
  return `${objectLabel(doc, record.pair[0])} × ${objectLabel(doc, record.pair[1])} [${record.severity}, ${record.aspects[0]}/${record.aspects[1]}]`;
}

/** `P-301 (el-1) × member (el-2)` without severity. */
export function labelPair(doc: CadDocument, record: InterferenceRecord): string {
  return `${objectLabel(doc, record.pair[0])} / ${objectLabel(doc, record.pair[1])}`;
}
