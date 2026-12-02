/** `import_cable_list` (ELC §4): the cable list (one or many cables); ends resolve to equipment (top centre) or explicit points; nothing is defaulted. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { nextId } from '@lib/id';
import { refuse } from '../codes';
import { getElectrical, withElectrical, SEGREGATION_CLASSES, type Cable } from '../model';
import { cableDraftOf } from './cableInput';
import { parseCableCsv } from './csv';

const endParam = z
  .union([
    z.string().describe('Equipment tag.'),
    z.array(z.number()).describe('Explicit point [x, y, z], mm.'),
    z.object({
      equipment: z.string().describe('Equipment tag or id: the end sits at its top centre unless point is given.').optional(),
      point: z.array(z.number()).describe('Explicit point [x, y, z], mm (world).').optional(),
    }),
  ])
  .describe('Cable end: an equipment tag ("MCC-1": top centre of that equipment), a point [x, y, z] in mm, or { equipment?, point? }.');

/** One cable row: odMm / bendFactor / segregation are optional in the schema so that a missing value is refused with ELC_CABLE_DATA_MISSING. */
const cableRow = z
  .object({
    tag: z.string().describe('Unique cable tag, e.g. "C-101".'),
    odMm: z.number().describe('Cable outside diameter, mm (> 0; required).').optional(),
    bendFactor: z
      .number()
      .describe('Minimum bend radius as a multiple of odMm (> 0; required, from the cable data sheet / code: 8, 12 ...).')
      .optional(),
    segregation: z.enum(SEGREGATION_CLASSES).describe('Segregation class (required).').optional(),
    kgPerM: z.number().describe('Cable weight, kg per metre (> 0).').optional(),
    type: z.string().describe('Cable type label for the takeoff, e.g. "XLPE 3x95".').optional(),
    from: endParam.optional(),
    to: endParam.optional(),
  })
  .describe('One cable: tag, odMm, bendFactor, segregation, from, to, optional kgPerM and type.');

/**
 * @affects systems.electrical.cables[new ids] (all rows or none)
 * @invariant atomic: one bad row refuses the whole import and names the row; rows come from `rows` or a CSV text (header: tag, odMm, bendFactor, segregation, from, to, kgPerM?, type?, fromPoint?, toPoint?)
 * @invariant odMm, bendFactor, segregation are required inputs (never defaulted); tags are unique; ends must resolve now; one cable = `rows: [row]` (the retired add_cable)
 * @failure neither / both of rows and csv, no rows, unreadable CSV -> ELC_IMPORT_INVALID; a bad row -> that row's ELC_CABLE_* code; duplicate tag in the file or the document -> ELC_CABLE_DUPLICATE
 */
export const importCableList = defineCommand({
  name: 'import_cable_list',
  description:
    'Add cables to the cable list (one cable = one row). `rows`: array of { tag, outside diameter odMm, minimum bend radius factor bendFactor (radius = bendFactor x odMm), segregation class ' +
    `(${SEGREGATION_CLASSES.join(', ')}; only equal classes share containment by default), ends from / to (equipment tag = its top centre, [x, y, z] mm, or { equipment, point }), optional kgPerM and type }; ` +
    'or `csv` text (header line tag, odMm, bendFactor, segregation, from, to, optional kgPerM, type, fromPoint, toPoint "x y z"; comma / semicolon / tab). All rows or none: a bad row refuses the import and is named. ' +
    'With the CLI, file=<path> fills csv. route_cables then routes the cables through the containment.',
  params: z.object({
    rows: z.array(cableRow).describe('The cables, one object per cable (give rows or csv, not both).').optional(),
    csv: z.string().describe('The cable list as CSV text (give rows or csv, not both).').optional(),
  }),
  run: (doc, { rows, csv }): CommandResult => {
    if ((rows === undefined) === (csv === undefined))
      return refuse(doc, 'import_cable_list', 'ELC_IMPORT_INVALID', 'give exactly one of rows and csv', [], ['rows', 'csv']);
    let records: ReadonlyArray<Record<string, unknown>>;
    if (csv !== undefined) {
      const parsed = parseCableCsv(csv);
      if (!parsed.ok) return refuse(doc, 'import_cable_list', 'ELC_IMPORT_INVALID', parsed.reason, [], ['csv']);
      records = parsed.rows;
    } else records = rows ?? [];
    const electrical = getElectrical(doc);
    const tags = new Set(Object.values(electrical.cables).map((cable) => cable.tag));
    const cables: Cable[] = [];
    for (let n = 0; n < records.length; n++) {
      const draft = cableDraftOf(doc, records[n] ?? {});
      if (!draft.ok) return refuse(doc, 'import_cable_list', draft.code, `row ${n}: ${draft.reason}`, [], [`rows.${n}`]);
      if (tags.has(draft.cable.tag))
        return refuse(
          doc,
          'import_cable_list',
          'ELC_CABLE_DUPLICATE',
          `row ${n}: tag ${draft.cable.tag} is already used`,
          [draft.cable.tag],
          [`rows.${n}.tag`],
        );
      tags.add(draft.cable.tag);
      cables.push({ id: nextId('cable'), ...draft.cable });
    }
    if (cables.length === 0) return refuse(doc, 'import_cable_list', 'ELC_IMPORT_INVALID', 'no rows', [], ['rows']);
    return {
      document: withElectrical(doc, {
        ...electrical,
        cables: { ...electrical.cables, ...Object.fromEntries(cables.map((cable) => [cable.id, cable])) },
        cableOrder: [...electrical.cableOrder, ...cables.map((cable) => cable.id)],
      }),
      summary: `Imported ${cables.length} cable(s): ${cables[0]?.tag}${cables.length > 1 ? ` .. ${cables.at(-1)?.tag}` : ''}.`,
      affected: cables.map((cable) => cable.id),
    };
  },
});
