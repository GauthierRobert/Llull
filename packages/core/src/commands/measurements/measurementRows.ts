/** Rows of stored measurements as read now (shared by list_measurements and measurement_report). */

import type { CadDocument } from '../../model/types';
import type { Measurement, MeasurementRef } from '../../model/measurements';
import { evaluateMeasurement, type MeasurementReading } from '../../geometry/measurementReading';

export interface MeasurementRow {
  readonly id: string;
  readonly name: string;
  readonly kind: Measurement['kind'];
  readonly refs: readonly MeasurementRef[];
  readonly value: number | null;
  readonly unit: string;
  readonly status: MeasurementReading['status'];
  /** Value with unit at the document's display precision ("12.500 mm"), or the status when there is no value. */
  readonly display: string;
  readonly vector?: readonly [number, number, number];
  readonly problem?: string;
}

/** "12.500 mm", "[1.000, 2.000, 3.000] mm" for a point, or the status when there is no value. */
export function formatMeasurementValue(doc: Pick<CadDocument, 'displayPrecision'>, reading: MeasurementReading): string {
  if (reading.value === null) return reading.status;
  const digits = (n: number): string => n.toFixed(doc.displayPrecision);
  const text = reading.vector === undefined ? digits(reading.value) : `[${reading.vector.map(digits).join(', ')}]`;
  return reading.unit === '°' ? `${text}°` : `${text} ${reading.unit}`;
}

/** Stored measurements (in creation order, optionally only `ids`) with the value each reads now. */
export function measurementRows(doc: CadDocument, ids?: readonly string[]): MeasurementRow[] {
  return Object.values(doc.measurements ?? {})
    .filter((m) => ids === undefined || ids.includes(m.id))
    .map((m) => {
      const reading = evaluateMeasurement(doc, m);
      return {
        id: m.id,
        name: m.label ?? m.id,
        kind: m.kind,
        refs: m.refs,
        value: reading.value,
        unit: reading.unit,
        status: reading.status,
        display: formatMeasurementValue(doc, reading),
        ...(reading.vector === undefined ? {} : { vector: reading.vector }),
        ...(reading.problem === undefined ? {} : { problem: reading.problem }),
      };
    });
}
