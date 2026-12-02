/** `import_electrical_reference` and `correlate_electrical` (FR-S3P-08, FR-ELC-04/05/11): an external cable schedule / instrument index as reference data, and the per-record correlation status against the model. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuse } from '../codes';
import { getElectrical, withElectrical, type ElectricalReference } from '../model';
import { correlate, type CorrelationRow } from './correlate';
import { parseReferenceCsv, type ReferenceKind } from './parseReference';

const kindParam = z.enum(['cables', 'instruments']);

/**
 * @affects systems.electrical.reference (the rows of `kind` replaced; the other kind and the model are untouched)
 * @invariant reference data is read-only evidence: it never creates cables or instruments; headers match the llull fields by name (cable: tag, from, to, type, odMm, segregation, kgPerM; instrument: tag, loop, type, signal, equipment, cable) case- and punctuation-insensitively
 * @failure unreadable CSV, no tag column, duplicate / empty tag, no rows -> ELC_REFERENCE_INVALID
 */
export const importElectricalReference = defineCommand({
  name: 'import_electrical_reference',
  description:
    'Import an external Smart Electrical / Instrumentation export as reference data: kind "cables" (a cable schedule CSV: tag, from, to, type, od, segregation / class, kgPerM ...) or "instruments" (an instrument index CSV: tag, loop, type, signal, equipment, cable). ' +
    'Replaces the previous rows of that kind. The model is not changed: correlate_electrical compares model and reference per tag, update_from_electrical_reference applies chosen attributes. With the CLI, file=<path> fills csv. data = { kind, rows }.',
  params: z.object({
    kind: kindParam.describe('Which export the CSV is.'),
    csv: z.string().max(20_000_000).describe('The export as CSV text (comma / semicolon / tab; first line = headers).'),
    source: z.string().max(200).describe('Free-text origin (file name, export date) kept with the data.').optional(),
  }),
  run: (doc, { kind, csv, source }): CommandResult => {
    const parsed = parseReferenceCsv(csv, kind);
    if (!parsed.ok) return refuse(doc, 'import_electrical_reference', 'ELC_REFERENCE_INVALID', parsed.reason, [], ['csv']);
    const electrical = getElectrical(doc);
    const before = electrical.reference;
    const reference: ElectricalReference = {
      source: source ?? before?.source ?? '',
      cables: kind === 'cables' ? parsed.rows : (before?.cables ?? []),
      instruments: kind === 'instruments' ? parsed.rows : (before?.instruments ?? []),
    };
    return {
      document: withElectrical(doc, { ...electrical, reference }),
      summary: `Imported ${parsed.rows.length} reference ${kind === 'cables' ? 'cable' : 'instrument'} row(s)${source === undefined ? '' : ` from ${source}`}.`,
      affected: [],
      data: { kind, rows: parsed.rows.length },
    };
  },
});

/**
 * @invariant pure query; rows are keyed by tag (the external key): reference order, then model-only records; only the fields the reference row gives are compared (numbers to 1e-6 relative, text case-insensitively); model-side equipment / cable are read by their current mark / tag
 * @failure no reference rows for the kind -> ELC_REFERENCE_MISSING
 */
export const correlateElectrical = defineCommand({
  name: 'correlate_electrical',
  description:
    'Correlate the model against the imported reference data per tag: status matched | mismatch (data.rows[].fields lists { field, model, reference }) | missing_in_model | missing_in_reference. kind: cables, instruments, or both (default). ' +
    'Compared fields: cables from, to, type, odMm, segregation, kgPerM; instruments loop, type, signal, equipment, cable. data = { rows, counts { matched, mismatch, missing_in_model, missing_in_reference } }.',
  annotations: { readOnly: true },
  params: z.object({ kind: z.enum(['cables', 'instruments', 'both']).describe('What to correlate (default both).').optional() }),
  run: (doc, { kind }): CommandResult => {
    const kinds: ReferenceKind[] = kind === undefined || kind === 'both' ? ['cables', 'instruments'] : [kind];
    const reference = getElectrical(doc).reference;
    const present = kinds.filter((each) => ((each === 'cables' ? reference?.cables : reference?.instruments) ?? []).length > 0);
    if (present.length === 0)
      return refuse(
        doc,
        'correlate_electrical',
        'ELC_REFERENCE_MISSING',
        `no reference rows for ${kinds.join(' / ')}: import_electrical_reference first`,
        [],
        ['kind'],
      );
    const rows: CorrelationRow[] = present.flatMap((each) => correlate(doc, each));
    const counts = { matched: 0, mismatch: 0, missing_in_model: 0, missing_in_reference: 0 };
    for (const row of rows) counts[row.status] += 1;
    return {
      document: doc,
      summary: `Correlation of ${present.join(' + ')}: ${counts.matched} matched, ${counts.mismatch} mismatch, ${counts.missing_in_model} missing in model, ${counts.missing_in_reference} missing in reference.`,
      affected: [],
      data: { rows, counts },
    };
  },
});
