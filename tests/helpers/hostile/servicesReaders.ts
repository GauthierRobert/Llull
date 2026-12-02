/** Hostile-input table: building-services readers (HVAC spec JSON, support catalogue JSON). */
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { parseHvacSpec } from '@aec/systems/hvac/spec/specSchema';
import { asText, repeated, type HostileReader } from './types';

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
];
