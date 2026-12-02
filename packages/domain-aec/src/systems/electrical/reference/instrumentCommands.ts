/** `import_instruments` (FR-S3P-08, S3P-INT-08): instrument records (tag, loop, type, signal) located on equipment and / or a piping line, optionally terminating a cable end. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { nextId } from '@lib/id';
import { getBuilding } from '../../../building/model';
import { findEquipment } from '../../../plant/equipment/commands/equipmentRef';
import { getPiping } from '../../../plant/piping/model';
import { refuse } from '../codes';
import { getElectrical, MAX_ELECTRICAL_RECORDS, withElectrical, type Cable, type Instrument } from '../model';
import { parseReferenceCsv } from './parseReference';

const row = z.object({
  tag: z.string().min(1).describe('Instrument tag, unique, e.g. "PT-101".'),
  loop: z.string().describe('Loop number, e.g. "L-101".').optional(),
  type: z.string().describe('Instrument type, e.g. "pressure transmitter".').optional(),
  signal: z.string().describe('Signal, e.g. "4-20 mA HART".').optional(),
  equipment: z.string().describe('Mark or id of the equipment the instrument is on (it must exist).').optional(),
  line: z.string().describe('Line number or id of the piping line the instrument is on (it must exist).').optional(),
  cable: z.string().describe('Tag or id of the cable that ends on the instrument (with side).').optional(),
  side: z.enum(['from', 'to']).describe('Which end of the cable terminates on the instrument (required with cable).').optional(),
});

type Row = z.infer<typeof row>;

function lineId(doc: CadDocument, reference: string): string | undefined {
  const piping = getPiping(doc);
  if (Object.hasOwn(piping.lines, reference)) return reference;
  return piping.lineOrder.find((id) => piping.lines[id]?.lineNumber === reference);
}

/** The instrument of one row, or why it is refused (row-numbered by the caller). */
function instrumentOf(doc: CadDocument, input: Row): Omit<Instrument, 'id'> | string {
  const slice = getElectrical(doc);
  const equipment = input.equipment === undefined ? undefined : findEquipment(getBuilding(doc), input.equipment);
  if (input.equipment !== undefined && equipment === undefined) return `no equipment "${input.equipment}"`;
  const line = input.line === undefined ? undefined : lineId(doc, input.line);
  if (input.line !== undefined && line === undefined) return `no piping line "${input.line}"`;
  if ((input.cable === undefined) !== (input.side === undefined)) return 'cable and side go together';
  const cable: Cable | undefined =
    input.cable === undefined
      ? undefined
      : (slice.cables[input.cable] ?? Object.values(slice.cables).find((candidate) => candidate.tag === input.cable));
  if (input.cable !== undefined && cable === undefined) return `no cable "${input.cable}"`;
  const end = cable === undefined || input.side === undefined ? undefined : cable[input.side];
  if (end?.equipment !== undefined && equipment !== undefined && findEquipment(getBuilding(doc), end.equipment)?.id !== equipment.id)
    return `cable ${cable?.tag ?? ''} ends ${input.side} on ${end.equipment}, not on ${equipment.mark}`;
  return {
    tag: input.tag.trim(),
    ...(input.loop === undefined ? {} : { loop: input.loop }),
    ...(input.type === undefined ? {} : { type: input.type }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    ...(equipment === undefined ? {} : { equipmentId: equipment.id }),
    ...(line === undefined ? {} : { lineId: line }),
    ...(cable === undefined || input.side === undefined ? {} : { cableId: cable.id, side: input.side }),
  };
}

/**
 * @affects systems.electrical.instruments[new ids], instrumentOrder
 * @invariant atomic: one bad row refuses the file and names the row; equipment, line and cable are stored by id (a rename keeps working); a cable end named on the cable must be on the instrument equipment; ids are step-scoped (`instrument-<step>.<k>`)
 * @failure neither / both of rows and csv, unreadable CSV, empty tag, duplicate tag (file or document) -> ELC_INSTRUMENT_DUPLICATE / ELC_INSTRUMENT_INVALID; unknown equipment / line / cable, cable without side, end on other equipment -> ELC_INSTRUMENT_INVALID
 */
export const importInstruments = defineCommand({
  name: 'import_instruments',
  description:
    'Add instruments to the model: rows [{ tag, loop?, type?, signal?, equipment?, line?, cable?, side? }] or csv text (header: tag, loop, type, signal, equipment, line, cable, side). equipment = mark or id of existing equipment, line = line number of an existing piping line, ' +
    'cable + side (from | to) = the cable end that terminates on the instrument. All rows or none. correlate_electrical compares them with an instrument index (import_electrical_reference). With the CLI, file=<path> fills csv. data = { count }.',
  params: z.object({
    rows: z.array(row).min(1).max(MAX_ELECTRICAL_RECORDS).describe('The instruments (give rows or csv, not both).').optional(),
    csv: z.string().max(20_000_000).describe('The instruments as CSV text (give rows or csv, not both).').optional(),
  }),
  run: (doc, { rows, csv }): CommandResult => {
    const fail = (code: string, message: string, paths: readonly string[] = []): CommandResult =>
      refuse(doc, 'import_instruments', code, message, [], paths);
    if ((rows === undefined) === (csv === undefined))
      return fail('ELC_INSTRUMENT_INVALID', 'give exactly one of rows and csv', ['rows', 'csv']);
    let input: Row[] = rows ?? [];
    if (csv !== undefined) {
      const parsed = parseInstrumentCsv(csv);
      if (typeof parsed === 'string') return fail('ELC_INSTRUMENT_INVALID', parsed, ['csv']);
      input = parsed;
    }
    const slice = getElectrical(doc);
    const tags = new Set(Object.values(slice.instruments ?? {}).map((instrument) => instrument.tag));
    const made: Instrument[] = [];
    for (const [index, each] of input.entries()) {
      const built = instrumentOf(doc, each);
      if (typeof built === 'string') return fail('ELC_INSTRUMENT_INVALID', `row ${index}: ${built}`, [`rows.${index}`]);
      if (tags.has(built.tag))
        return fail('ELC_INSTRUMENT_DUPLICATE', `row ${index}: instrument tag ${built.tag} is already used`, [`rows.${index}.tag`]);
      tags.add(built.tag);
      made.push({ id: nextId('instrument'), ...built });
    }
    return {
      document: withElectrical(doc, {
        ...slice,
        instruments: { ...(slice.instruments ?? {}), ...Object.fromEntries(made.map((each) => [each.id, each])) },
        instrumentOrder: [...(slice.instrumentOrder ?? []), ...made.map((each) => each.id)],
      }),
      summary: `Imported ${made.length} instrument(s): ${made[0]?.tag}${made.length > 1 ? ` .. ${made.at(-1)?.tag}` : ''}.`,
      affected: made.map((each) => each.id),
      data: { count: made.length },
    };
  },
});

/** Rows of an instrument CSV (header names as the row keys), or the reason. */
function parseInstrumentCsv(text: string): Row[] | string {
  const parsed = parseReferenceCsv(text, 'instruments');
  if (!parsed.ok) return parsed.reason;
  return parsed.rows.map((each) => {
    const attributes = each.attributes;
    const side = attributes['side'];
    return {
      tag: each.tag,
      ...(attributes['loop'] === undefined ? {} : { loop: attributes['loop'] }),
      ...(attributes['type'] === undefined ? {} : { type: attributes['type'] }),
      ...(attributes['signal'] === undefined ? {} : { signal: attributes['signal'] }),
      ...(attributes['equipment'] === undefined ? {} : { equipment: attributes['equipment'] }),
      ...(attributes['line'] === undefined ? {} : { line: attributes['line'] }),
      ...(attributes['cable'] === undefined ? {} : { cable: attributes['cable'] }),
      ...(side === 'from' || side === 'to' ? { side } : {}),
    };
  });
}
