/** `update_from_electrical_reference` (FR-S3P-08, S3P-ELE-07 / INT-08): applies chosen attributes of the imported reference rows to the cables / instruments of the model. */

import { ownValues } from '../../shared/own';
import { endConflict } from './endCheck';
import { appendAll } from '@lib/appendAll';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { getBuilding } from '../../../building/model';
import { findEquipment } from '../../../plant/equipment/commands/equipmentRef';
import { cableDraftOf } from '../cables/cableInput';
import { refuse } from '../codes';
import { withDerivedMarkers } from '../markers/deriveMarkers';
import { getElectrical, withElectrical, type Cable, type ElectricalSlice, type Instrument } from '../model';
import { correlate, type CorrelationRow } from './correlate';
import { fieldsOf, type ReferenceKind } from './parseReference';

interface Skipped {
  readonly tag: string;
  readonly field: string;
  readonly reason: string;
}

/** The cable with the chosen reference values applied (validated like import_cable_list), or why a field cannot be applied. */
function updatedCable(
  doc: CadDocument,
  cable: Cable,
  row: CorrelationRow,
  fields: ReadonlySet<string>,
  ends: ReadonlyMap<string, readonly Instrument[]>,
): { cable: Cable; applied: string[]; skipped: Skipped[] } {
  const raw: Record<string, unknown> = {
    tag: cable.tag,
    odMm: cable.odMm,
    bendFactor: cable.bendFactor,
    segregation: cable.segregation,
    ...(cable.kgPerM === undefined ? {} : { kgPerM: cable.kgPerM }),
    ...(cable.type === undefined ? {} : { type: cable.type }),
    from: cable.from,
    to: cable.to,
  };
  const applied: string[] = [];
  const skipped: Skipped[] = [];
  for (const difference of row.fields.filter((each) => fields.has(each.field))) {
    const candidate = { ...raw };
    const value = difference.field === 'odMm' || difference.field === 'kgPerM' ? Number(difference.reference) : difference.reference;
    candidate[difference.field] = difference.field === 'from' || difference.field === 'to' ? { equipment: difference.reference } : value;
    const checked = cableDraftOf(doc, candidate);
    const side = difference.field === 'from' || difference.field === 'to' ? difference.field : undefined;
    const end = side === undefined || !checked.ok ? undefined : checked.cable[side];
    const joined = side === undefined || end === undefined ? [] : (ends.get(`${cable.id}|${side}`) ?? []);
    const clash = joined.flatMap((item) => {
      const reason = endConflict(doc, end, item.equipmentId, getBuilding(doc).elements[item.equipmentId ?? '']?.mark ?? '');
      return reason === null ? [] : [{ item, reason }];
    })[0];
    if (clash !== undefined)
      skipped.push({ tag: cable.tag, field: difference.field, reason: `instrument ${clash.item.tag} terminates there: ${clash.reason}` });
    else if (checked.ok) {
      Object.assign(raw, candidate);
      applied.push(difference.field);
    } else skipped.push({ tag: cable.tag, field: difference.field, reason: checked.reason });
  }
  const draft = cableDraftOf(doc, raw);
  return { cable: draft.ok ? { id: cable.id, ...draft.cable } : cable, applied: draft.ok ? applied : [], skipped };
}

function updatedInstrument(
  doc: CadDocument,
  slice: ElectricalSlice,
  instrument: Instrument,
  row: CorrelationRow,
  fields: ReadonlySet<string>,
): { instrument: Instrument; applied: string[]; skipped: Skipped[] } {
  let next: Instrument = instrument;
  const applied: string[] = [];
  const skipped: Skipped[] = [];
  const skip = (field: string, reason: string): void => void skipped.push({ tag: instrument.tag, field, reason });
  for (const difference of row.fields.filter((each) => fields.has(each.field))) {
    const { field, reference } = difference;
    if (field === 'loop' || field === 'type' || field === 'signal') next = { ...next, [field]: reference };
    else if (field === 'equipment') {
      const equipment = findEquipment(getBuilding(doc), reference);
      if (equipment === undefined) {
        skip(field, `no equipment "${reference}"`);
        continue;
      }
      const end = next.cableId === undefined || next.side === undefined ? undefined : slice.cables[next.cableId]?.[next.side];
      const conflict = endConflict(doc, end, equipment.id, equipment.mark);
      if (conflict !== null) {
        skip(field, `the joined ${conflict}`);
        continue;
      }
      next = { ...next, equipmentId: equipment.id };
    } else {
      const cable = Object.values(slice.cables).find((candidate) => candidate.tag === reference);
      if (cable === undefined || next.side === undefined) {
        skip(field, cable === undefined ? `no cable "${reference}"` : 'the instrument has no cable side to move');
        continue;
      }
      const equipmentMark = next.equipmentId === undefined ? undefined : getBuilding(doc).elements[next.equipmentId]?.mark;
      const conflict = endConflict(doc, cable[next.side], next.equipmentId, equipmentMark ?? next.equipmentId ?? '');
      if (conflict !== null) {
        skip(field, `cable ${cable.tag} ${next.side}: ${conflict}`);
        continue;
      }
      next = { ...next, cableId: cable.id };
    }
    applied.push(field);
  }
  return { instrument: next, applied, skipped };
}

/**
 * @affects systems.electrical.cables[id] (and its stored route, cleared when from / to / od / segregation changed, with its markers) or systems.electrical.instruments[id]
 * @invariant only tags with status mismatch and only the chosen fields are applied; cable values are validated like import_cable_list (an invalid value is skipped and reported, never applied); a changed cable drops its stored route (route_cables again); correlate_electrical afterwards shows the applied fields as matched
 * @failure no reference rows -> ELC_REFERENCE_MISSING; fields empty or not fields of the kind -> ELC_REFERENCE_INVALID
 */
export const updateFromElectricalReference = defineCommand({
  name: 'update_from_electrical_reference',
  description:
    'Apply attributes of the imported reference to the model: for the chosen kind (cables | instruments) and fields (cables: from, to, type, odMm, segregation, kgPerM; instruments: loop, type, signal, equipment, cable), every tag whose correlation status is mismatch gets the reference value. ' +
    'Optionally limit to tags. Invalid values (unknown equipment, bad number) are skipped and reported in data.skipped. A changed cable loses its stored route (route_cables again). Missing records are never created. data = { applied: [{ tag, fields }], skipped: [{ tag, field, reason }] }.',
  params: z.object({
    kind: z.enum(['cables', 'instruments']).describe('Which records to update.'),
    fields: z.array(z.string().min(1)).min(1).max(10).describe('Attributes to take from the reference (e.g. ["type", "to"]).'),
    tags: z.array(z.string().min(1)).max(200000).describe('Only these tags (default: every mismatch).').optional(),
  }),
  run: (doc, { kind, fields, tags }): CommandResult => {
    const fail = (code: string, message: string, paths: readonly string[]): CommandResult =>
      refuse(doc, 'update_from_electrical_reference', code, message, [], paths);
    const known = fieldsOf(kind);
    const bad = fields.filter((field) => !known.includes(field));
    if (bad.length > 0) return fail('ELC_REFERENCE_INVALID', `not ${kind} fields: ${bad.join(', ')} (${known.join(', ')})`, ['fields']);
    const slice = getElectrical(doc);
    if (((kind === 'cables' ? slice.reference?.cables : slice.reference?.instruments) ?? []).length === 0)
      return fail('ELC_REFERENCE_MISSING', `no reference rows for ${kind}: import_electrical_reference first`, ['kind']);
    const chosen = new Set(fields);
    const only = tags === undefined ? undefined : new Set(tags);
    const rows = correlate(doc, kind as ReferenceKind).filter(
      (row) => row.status === 'mismatch' && (only === undefined || only.has(row.tag)),
    );
    const cables: Record<string, Cable> = {};
    const instruments: Record<string, Instrument> = {};
    const applied: Array<{ tag: string; fields: string[] }> = [];
    const skipped: Skipped[] = [];
    const rerouted: string[] = [];
    const ends = new Map<string, Instrument[]>();
    for (const item of ownValues(slice.instruments ?? {}, slice.instrumentOrder ?? [])) {
      if (item.cableId === undefined || item.side === undefined) continue;
      const key = `${item.cableId}|${item.side}`;
      ends.set(key, [...(ends.get(key) ?? []), item]);
    }
    for (const row of rows) {
      const id = row.id as string;
      if (kind === 'cables') {
        const result = updatedCable(doc, slice.cables[id] as Cable, row, chosen, ends);
        appendAll(skipped, result.skipped);
        if (result.applied.length === 0) continue;
        cables[id] = result.cable;
        applied.push({ tag: row.tag, fields: result.applied });
        if (result.applied.some((field) => field !== 'type' && field !== 'kgPerM') && Object.hasOwn(slice.paths, id)) rerouted.push(id);
      } else {
        const result = updatedInstrument(doc, slice, (slice.instruments ?? {})[id] as Instrument, row, chosen);
        appendAll(skipped, result.skipped);
        if (result.applied.length === 0) continue;
        instruments[id] = result.instrument;
        applied.push({ tag: row.tag, fields: result.applied });
      }
    }
    if (applied.length === 0)
      return {
        document: doc,
        summary: `Nothing applied (${rows.length} mismatching ${kind}, ${skipped.length} value(s) skipped).`,
        affected: [],
        data: { applied, skipped },
      };
    const paths = Object.fromEntries(Object.entries(slice.paths).filter(([id]) => !rerouted.includes(id)));
    const next = withDerivedMarkers({
      ...slice,
      cables: { ...slice.cables, ...cables },
      instruments: slice.instruments === undefined ? undefined : { ...slice.instruments, ...instruments },
      paths,
    } as ElectricalSlice);
    const cleaned = next.instruments === undefined ? (({ instruments: _drop, ...rest }) => rest)(next) : next;
    return {
      document: withElectrical(doc, cleaned as ElectricalSlice),
      summary: `Applied reference values to ${applied.length} ${kind === 'cables' ? 'cable' : 'instrument'}(s) (${applied
        .map((each) => `${each.tag}: ${each.fields.join('+')}`)
        .slice(0, 5)
        .join(
          '; ',
        )}${applied.length > 5 ? ' ...' : ''})${rerouted.length === 0 ? '' : `; ${rerouted.length} stored route(s) cleared: route_cables again`}${skipped.length === 0 ? '' : `; ${skipped.length} value(s) skipped`}.`,
      affected: Object.keys(kind === 'cables' ? cables : instruments),
      data: { applied, skipped },
    };
  },
});
