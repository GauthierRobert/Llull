/** `add_cable` and `import_cable_list` (ELC §4): the cable list; ends resolve to equipment (top centre) or explicit points; nothing is defaulted. */

import { defineCommand, untypedArray, z } from '@core/commands/schema';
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

/**
 * @affects systems.electrical.cables[new id]
 * @invariant odMm, bendFactor, segregation are required inputs (never defaulted); the tag is unique; ends must resolve now
 * @failure missing / invalid data -> ELC_CABLE_DATA_MISSING; unknown equipment or an end with no tag and no point -> ELC_CABLE_END_UNKNOWN; duplicate tag -> ELC_CABLE_DUPLICATE
 */
export const addCable = defineCommand({
  name: 'add_cable',
  description:
    'Add one cable to the cable list: tag, outside diameter odMm, minimum bend radius factor bendFactor (radius = bendFactor x odMm), segregation class ' +
    `(${SEGREGATION_CLASSES.join(', ')}; only equal classes share containment by default), ends from / to, optional kgPerM and type. route_cables then routes it through the containment.`,
  params: z.object({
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
  }),
  run: (doc, params): CommandResult => {
    const electrical = getElectrical(doc);
    const draft = cableDraftOf(doc, params);
    if (!draft.ok) return refuse(doc, 'add_cable', draft.code, draft.reason, [], []);
    if (Object.values(electrical.cables).some((cable) => cable.tag === draft.cable.tag))
      return refuse(doc, 'add_cable', 'ELC_CABLE_DUPLICATE', `tag ${draft.cable.tag} is already used`, [draft.cable.tag]);
    const cable: Cable = { id: nextId('cable'), ...draft.cable };
    return {
      document: withElectrical(doc, {
        ...electrical,
        cables: { ...electrical.cables, [cable.id]: cable },
        cableOrder: [...electrical.cableOrder, cable.id],
      }),
      summary: `Added cable ${cable.tag} (${cable.id}): OD ${cable.odMm} mm, bend radius >= ${cable.bendFactor * cable.odMm} mm, class ${cable.segregation}.`,
      affected: [cable.id],
    };
  },
});

/**
 * @affects systems.electrical.cables[new ids] (all rows or none)
 * @invariant atomic: one bad row refuses the whole import and names the row; rows come from `rows` or a CSV text (header: tag, odMm, bendFactor, segregation, from, to, kgPerM?, type?, fromPoint?, toPoint?)
 * @failure neither / both of rows and csv, unreadable CSV -> ELC_IMPORT_INVALID; a bad row -> that row's ELC_CABLE_* code; duplicate tag in the file or the document -> ELC_CABLE_DUPLICATE
 */
export const importCableList = defineCommand({
  name: 'import_cable_list',
  description:
    'Import a cable list: `rows` (array of { tag, odMm, bendFactor, segregation, from, to, kgPerM?, type? }; from / to = equipment tag, [x, y, z] or { equipment, point }) ' +
    'or `csv` text (header line tag, odMm, bendFactor, segregation, from, to, optional kgPerM, type, fromPoint, toPoint "x y z"; comma / semicolon / tab). All rows or none: a bad row refuses the import and is named. ' +
    'With the CLI, file=<path> fills csv.',
  params: z.object({
    rows: untypedArray('Cable rows: objects with tag, odMm, bendFactor, segregation, from, to (see the command description).').optional(),
    csv: z.string().describe('The cable list as CSV text (give rows or csv, not both).').optional(),
  }),
  run: (doc, { rows, csv }): CommandResult => {
    if ((rows === undefined) === (csv === undefined))
      return refuse(doc, 'import_cable_list', 'ELC_IMPORT_INVALID', 'give exactly one of rows and csv', [], ['rows', 'csv']);
    let records: unknown[];
    if (csv !== undefined) {
      const parsed = parseCableCsv(csv);
      if (!parsed.ok) return refuse(doc, 'import_cable_list', 'ELC_IMPORT_INVALID', parsed.reason, [], ['csv']);
      records = parsed.rows;
    } else records = rows as unknown[];
    const electrical = getElectrical(doc);
    const tags = new Set(Object.values(electrical.cables).map((cable) => cable.tag));
    const cables: Cable[] = [];
    for (let n = 0; n < records.length; n++) {
      const record = records[n];
      if (typeof record !== 'object' || record === null || Array.isArray(record))
        return refuse(doc, 'import_cable_list', 'ELC_IMPORT_INVALID', `row ${n} is not an object`, [], [`rows.${n}`]);
      const draft = cableDraftOf(doc, record as Record<string, unknown>);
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
