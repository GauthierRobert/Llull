/** Per-cable / per-instrument correlation of the llull model against imported reference rows (S3P-ELE-07, S3P-INT-08): matched, missing in model, missing in reference, mismatch with the field list. */

import type { CadDocument } from '@core/model/types';
import { getBuilding } from '../../../building/model';
import { ownValues } from '../../shared/own';
import { endLabel } from '../cables/endLabel';
import { getElectrical, type Cable, type ElectricalSlice, type Instrument, type ReferenceRow } from '../model';
import { fieldsOf, type ReferenceKind } from './parseReference';

export type CorrelationStatus = 'matched' | 'missing_in_model' | 'missing_in_reference' | 'mismatch';

export interface FieldDifference {
  readonly field: string;
  readonly model: string | null;
  readonly reference: string;
}

export interface CorrelationRow {
  readonly kind: ReferenceKind;
  readonly tag: string;
  readonly status: CorrelationStatus;
  /** Id of the model record (absent when missing in the model). */
  readonly id?: string;
  readonly fields: readonly FieldDifference[];
}

const text = (value: string | number | undefined): string | null => (value === undefined ? null : String(value));

/** The comparable attributes of a cable as text. */
export function cableValues(cable: Cable): Record<string, string | null> {
  return {
    from: endLabel(cable.from) || null,
    to: endLabel(cable.to) || null,
    type: text(cable.type),
    odMm: text(cable.odMm),
    segregation: cable.segregation,
    kgPerM: text(cable.kgPerM),
  };
}

/** The comparable attributes of an instrument as text (equipment by current mark, cable by current tag). */
export function instrumentValues(doc: CadDocument, slice: ElectricalSlice, instrument: Instrument): Record<string, string | null> {
  const equipment = instrument.equipmentId === undefined ? undefined : getBuilding(doc).elements[instrument.equipmentId];
  const cable = instrument.cableId === undefined ? undefined : (slice.cables[instrument.cableId] as Cable | undefined);
  return {
    loop: text(instrument.loop),
    type: text(instrument.type),
    signal: text(instrument.signal),
    equipment: equipment?.mark ?? null,
    cable: cable?.tag ?? null,
  };
}

const NUMERIC = new Set(['odMm', 'kgPerM']);

function same(field: string, model: string | null, reference: string): boolean {
  if (model === null) return false;
  if (NUMERIC.has(field)) {
    const [a, b] = [Number(model), Number(reference)];
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a));
  }
  return model.normalize('NFC').trim().toLowerCase() === reference.normalize('NFC').trim().toLowerCase();
}

/** The fields (of the reference row, among the kind's fields) where the model differs. */
export function differences(kind: ReferenceKind, model: Record<string, string | null>, reference: ReferenceRow): FieldDifference[] {
  return fieldsOf(kind).flatMap((field) => {
    const wanted = Object.hasOwn(reference.attributes, field) ? reference.attributes[field] : undefined;
    if (wanted === undefined) return [];
    const have = model[field] ?? null;
    return same(field, have, wanted) ? [] : [{ field, model: have, reference: wanted }];
  });
}

/** Correlation rows of one kind: reference order first, then model-only records in model order. */
export function correlate(doc: CadDocument, kind: ReferenceKind): CorrelationRow[] {
  const slice = getElectrical(doc);
  const reference = (kind === 'cables' ? slice.reference?.cables : slice.reference?.instruments) ?? [];
  const models =
    kind === 'cables'
      ? ownValues(slice.cables, slice.cableOrder).map((cable) => ({ id: cable.id, tag: cable.tag, values: cableValues(cable) }))
      : ownValues(slice.instruments ?? {}, slice.instrumentOrder ?? []).map((instrument) => ({
          id: instrument.id,
          tag: instrument.tag,
          values: instrumentValues(doc, slice, instrument),
        }));
  const byTag = new Map(models.map((model) => [model.tag, model]));
  const rows: CorrelationRow[] = [];
  const seen = new Set<string>();
  for (const row of reference) {
    const model = byTag.get(row.tag);
    seen.add(row.tag);
    if (model === undefined) {
      rows.push({ kind, tag: row.tag, status: 'missing_in_model', fields: [] });
      continue;
    }
    const fields = differences(kind, model.values, row);
    rows.push({ kind, tag: row.tag, id: model.id, status: fields.length === 0 ? 'matched' : 'mismatch', fields });
  }
  for (const model of models)
    if (!seen.has(model.tag)) rows.push({ kind, tag: model.tag, id: model.id, status: 'missing_in_reference', fields: [] });
  return rows;
}
