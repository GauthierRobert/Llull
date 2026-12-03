/** Hostile-input table: building-services readers (HVAC spec JSON, support catalogue JSON). */
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { parseHvacSpec } from '@aec/systems/hvac/spec/specSchema';
import { uint8ArrayToBase64 } from '@lib/base64';
import { xlsxWrite } from '@lib/xlsxWrite';
import { GRID_COLUMNS } from '@aec/systems/coordinates/grids/gridTable';
import { asBytes, asText, repeated, type HostileReader } from './types';

const HVAC_SPEC = {
  id: 'GALV',
  shapes: ['round'],
  roundSizesMm: [100, 200, 300],
  roughnessMm: 0.09,
  fittings: [{ type: 'elbow90', shape: 'round', radiusFactor: 1.5, lossCoefficient: 0.22, source: 'project' }],
};

const catalogBuild = (records: number): string =>
  repeated(
    '{"id":"cat","components":[',
    (index) => `${index === 0 ? '' : ','}{"type":"rod-${index}","ratedLoadN":1000,"source":"maker"}`,
    ']}',
    Math.max(1, records),
  );

const parsedJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError) return undefined;
    throw error;
  }
};

const objectOf = (text: string): Record<string, unknown> => {
  const value = parsedJson(text);
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
};

export const SERVICES_READERS: readonly HostileReader[] = [
  {
    name: 'hvac: parseHvacSpec (HVAC spec JSON)',
    covers: ['domain-aec/src/systems/hvac/spec/specSchema.ts:parseHvacSpec'],
    input: 'text',
    build: () => JSON.stringify(HVAC_SPEC),
    skipLinear: 'a schema-validated JSON file: the sample is a fixed spec, not a scalable record list',
    read: (input) => parseHvacSpec(parsedJson(asText(input))),
    accepts: (result) => (result as { ok: boolean }).ok,
  },
  {
    name: 'hvac: import_hvac_spec (execute)',
    covers: ['import_hvac_spec'],
    input: 'text',
    build: () => JSON.stringify(HVAC_SPEC),
    skipLinear: 'a schema-validated JSON file: the sample is a fixed spec, not a scalable record list',
    read: (input) => execute(createEmptyDocument(), 'import_hvac_spec', { spec: objectOf(asText(input)) }),
    accepts: (result) => (result as { summary: string }).summary.startsWith('Stored'),
  },
  {
    name: 'supports: import_support_catalog (execute)',
    covers: ['import_support_catalog'],
    input: 'text',
    build: catalogBuild,
    read: (input) => execute(createEmptyDocument(), 'import_support_catalog', { catalog: objectOf(asText(input)) }),
    accepts: (result) => (result as { summary: string }).summary.startsWith('Stored'),
  },
  {
    name: 'coordinates: import_grid (grid table CSV, execute)',
    covers: ['import_grid', 'domain-aec/src/systems/coordinates/grids/gridTable.ts:readGridTable'],
    input: 'text',
    build: (records) => repeated(`${GRID_COLUMNS.join(',')}\n`, (index) => `plane,P${index},,,,,,${index},\n`, '', Math.max(1, records)),
    read: (input) => execute(createEmptyDocument(), 'import_grid', { csv: asText(input) }),
    accepts: (result) => (result as { summary: string }).summary.startsWith('Imported'),
  },
  {
    name: 'coordinates: import_grid (axis rows, execute)',
    covers: [],
    input: 'text',
    build: (records) =>
      repeated(
        `${GRID_COLUMNS.join(',')}\n`,
        (index) => `axis,A${index},,${index * 1000},0,${index * 1000},1000,,\n`,
        '',
        Math.max(1, Math.min(records, 10000)),
      ),
    read: (input) => execute({ ...createEmptyDocument(), units: 'mm' }, 'import_grid', { csv: asText(input) }),
    accepts: (result) => (result as { summary: string }).summary.startsWith('Imported'),
    maxRecords: 1 << 14,
  },
  {
    name: 'coordinates: import_grid (radial + angle + radius rows, execute)',
    covers: [],
    input: 'text',
    build: (records) =>
      repeated(
        `${GRID_COLUMNS.join(',')}\n`,
        (index) => `radial,R${index},,0,0,,,,\nangle,R${index},,,,,,0,\nradius,R${index},,,,,,1000,\n`,
        '',
        Math.max(1, records),
      ),
    read: (input) => execute({ ...createEmptyDocument(), units: 'mm' }, 'import_grid', { csv: asText(input) }),
    accepts: (result) => (result as { summary: string }).summary.startsWith('Imported'),
    maxRecords: 1 << 14,
  },
  {
    name: 'coordinates: import_grid (grid table XLSX, execute)',
    covers: [],
    input: 'bytes',
    build: (records) =>
      xlsxWrite([
        {
          name: 'Grids',
          columns: GRID_COLUMNS.map((header) => ({ header })),
          rows: Array.from({ length: Math.max(1, records) }, (_, index) => [
            'plane',
            `P${index}`,
            null,
            null,
            null,
            null,
            null,
            index,
            null,
          ]),
        },
      ]),
    read: (input) => execute(createEmptyDocument(), 'import_grid', { xlsxBase64: uint8ArrayToBase64(asBytes(input)) }),
    accepts: (result) => (result as { summary: string }).summary.startsWith('Imported'),
    maxRecords: 1 << 14,
  },
];
