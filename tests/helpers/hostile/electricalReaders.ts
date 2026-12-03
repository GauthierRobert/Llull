/** Hostile-input table: electrical readers (cable-list CSV, containment spec JSON, cable end). */
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { parseCableCsv } from '@aec/systems/electrical/cables/csv';
import { parseReferenceCsv } from '@aec/systems/electrical/reference/parseReference';
import { parseSpec } from '@aec/systems/electrical/spec/specSchema';
import { asText, repeated, type HostileReader } from './types';

const HEADER = 'tag,odMm,bendFactor,segregation,fromPoint,toPoint\n';
const csvBuild = (records: number): string => HEADER + repeated('', (index) => `C-${index},20,8,lv_power,0 0 0,1 1 1\n`, '', records);

const SPEC = {
  id: 'LADDER-300',
  types: ['ladder'],
  widthsMm: [300],
  loadingDepthMm: 100,
  horizontalBendRadiusMm: 300,
  verticalBendRadiusMm: 300,
  fillLimit: 0.4,
  fillLimitSource: 'project',
};

const parsedJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError) return undefined;
    throw error;
  }
};

export const ELECTRICAL_READERS: readonly HostileReader[] = [
  {
    name: 'electrical: parseCableCsv (cable list)',
    covers: ['domain-aec/src/systems/electrical/cables/csv.ts:parseCableCsv'],
    input: 'text',
    build: csvBuild,
    skipLinear: 'refuses more than 20000 rows up front by design (named refusal)',
    read: (input) => parseCableCsv(asText(input)),
    accepts: (result) => (result as { ok: boolean }).ok,
  },
  {
    name: 'electrical: import_cable_list (execute, csv)',
    covers: ['import_cable_list'],
    input: 'text',
    build: csvBuild,
    skipLinear: 'refuses more than 20000 rows up front by design (named refusal)',
    read: (input) => execute(createEmptyDocument(), 'import_cable_list', { csv: asText(input) }),
    accepts: (result) => (result as { summary: string }).summary.startsWith('Imported'),
  },
  {
    name: 'electrical: parseSpec (containment spec JSON)',
    covers: ['domain-aec/src/systems/electrical/spec/specSchema.ts:parseSpec'],
    input: 'text',
    build: () => JSON.stringify(SPEC),
    skipLinear: 'a schema-validated JSON file: the sample is a fixed spec, not a scalable record list',
    read: (input) => parseSpec(parsedJson(asText(input))),
    accepts: (result) => (result as { ok: boolean }).ok,
  },
  {
    name: 'electrical: import_containment_spec (execute)',
    covers: ['import_containment_spec'],
    input: 'text',
    build: () => JSON.stringify(SPEC),
    skipLinear: 'a schema-validated JSON file: the sample is a fixed spec, not a scalable record list',
    read: (input) => {
      const spec = parsedJson(asText(input));
      return execute(createEmptyDocument(), 'import_containment_spec', { spec: typeof spec === 'object' && spec !== null ? spec : {} });
    },
    accepts: (result) => (result as { summary: string }).summary.startsWith('Imported'),
  },
  {
    name: 'electrical: parseReferenceCsv (cable schedule / instrument index export)',
    covers: ['domain-aec/src/systems/electrical/reference/parseReference.ts:parseReferenceCsv'],
    input: 'text',
    build: (records) => repeated('Cable Tag,From,To,Type\n', (index) => `C-${index},A,B,XLPE\n`, '', Math.max(1, records)),
    read: (input) => parseReferenceCsv(asText(input), 'cables'),
    accepts: (result) => (result as { ok: boolean }).ok,
  },
  {
    name: 'electrical: import_electrical_reference (execute)',
    covers: ['import_electrical_reference'],
    input: 'text',
    build: (records) => repeated('tag,loop,type\n', (index) => `PT-${index},L-${index},pressure\n`, '', Math.max(1, records)),
    read: (input) => execute(createEmptyDocument(), 'import_electrical_reference', { kind: 'instruments', csv: asText(input) }),
    accepts: (result) => (result as { summary: string }).summary.startsWith('Imported'),
  },
  {
    name: 'electrical: import_instruments (execute, CSV)',
    covers: ['import_instruments'],
    input: 'text',
    build: (records) => repeated('tag,loop\n', (index) => `PT-${index},L-${index}\n`, '', Math.max(1, records)),
    read: (input) => execute(createEmptyDocument(), 'import_instruments', { csv: asText(input) }),
    accepts: (result) => (result as { summary: string }).summary.startsWith('Imported'),
  },
];
