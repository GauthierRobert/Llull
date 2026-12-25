/**
 * @affects document-level units and displayPrecision, plus the stored densities (materials, laminae), which are per (document unit)³; affected:[]
 * @invariant lengths keep their number and are read in the new unit; a density keeps its physical value (kg/m³), so its stored number changes
 * @invariant units must be one of 'mm'|'cm'|'m'|'in'|'ft'; displayPrecision integer in [0, 20]
 * @failure invalid unit or negative/non-integer/>20 precision -> no-op, affected:[]
 */

import { DOCUMENT_UNITS } from '../../model/types';
import { densitiesInUnit } from '../../model/densityUnits';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { noop, report } from '../noop';
import { MAX_DISPLAY_PRECISION } from '../limits';

export const setUnits = defineCommand({
  name: 'set_units',
  annotations: { idempotent: true },
  description:
    'Set the document unit of length and/or the display precision (decimal places). ' +
    'Lengths keep their number and are read in the new unit (a 10 mm box becomes a 10 cm box; nothing is rescaled). Material and lamina densities keep ' +
    'their physical value in kg/m³. At least one of units or displayPrecision should be provided.',
  params: z.object({
    units: z
      .enum(DOCUMENT_UNITS)
      .optional()
      .describe(
        "Unit of length for the document. Allowed values: 'mm' (millimetres), " +
          "'cm' (centimetres), 'm' (metres), 'in' (inches), 'ft' (feet).",
      ),
    displayPrecision: z
      .number()
      .int()
      .optional()
      .describe('Number of decimal places to show when formatting length values (e.g. 2 → "12.50 mm"). Must be an integer in [0, 20].'),
  }),
  run: (doc, { units, displayPrecision }): CommandResult => {
    if (displayPrecision !== undefined && (displayPrecision < 0 || displayPrecision > MAX_DISPLAY_PRECISION))
      return noop(doc, `Invalid displayPrecision ${String(displayPrecision)}. Must be an integer in [0, ${MAX_DISPLAY_PRECISION}].`);
    if (units === undefined && displayPrecision === undefined)
      return noop(doc, 'No changes: provide at least one of units or displayPrecision.');
    const nextUnits = units ?? doc.units;
    const nextPrecision = displayPrecision ?? doc.displayPrecision;
    const summary = `Units set to ${nextUnits}, precision ${nextPrecision}.`;
    if (nextUnits === doc.units) return report({ ...doc, displayPrecision: nextPrecision }, summary);
    const converted = densitiesInUnit(doc, doc.units, nextUnits);
    const next = {
      ...doc,
      ...converted.fields,
      units: nextUnits,
      displayPrecision: nextPrecision,
      historyUnits: doc.historyUnits ?? doc.units,
    };
    const kept =
      doc.order.length === 0
        ? ''
        : ` Lengths keep their number: 1 ${doc.units} now reads 1 ${nextUnits} (the model is relabelled, not rescaled).`;
    const densities =
      converted.count === 0
        ? ''
        : ` ${converted.count} stored densit${converted.count === 1 ? 'y' : 'ies'} converted to g/${nextUnits}³ (same kg/m³).`;
    return report(next, `${summary}${kept}${densities}`);
  },
});
