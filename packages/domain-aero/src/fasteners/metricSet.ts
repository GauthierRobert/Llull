/**
 * The bundled ISO metric set: hexagon head screws ISO 4017 (threaded to the head), nuts ISO 4032 and flat washers ISO 7089, M3 to M24. The
 * values are the basic dimensions of these standards (facts, freely published by every maker), checked against the tables of the open-source
 * package bd_warehouse 0.4.0 (Apache-2.0); clearance holes ISO 273 (fine / medium series), entered from the published table.
 */

import type { FastenerFamily, FastenerSize } from './types';

interface MetricRow {
  readonly d: number;
  readonly pitch: number;
  /** Width across flats of the screw head and the nut. */
  readonly flats: number;
  readonly headHeight: number;
  /** Largest nut height: what the thread must reach through. */
  readonly nutHeightMax: number;
  readonly washerOd: number;
  readonly washerThickness: number;
  readonly washerThicknessMax: number;
  /** Clearance hole diameter: fine series, medium series. */
  readonly holeFine: number;
  readonly holeMedium: number;
  /** Shortest and longest listed screw. */
  readonly shortest: number;
  readonly longest: number;
}

const row = (
  [d, pitch, flats]: readonly [number, number, number],
  [headHeight, nutHeightMax]: readonly [number, number],
  [washerOd, washerThickness, washerThicknessMax]: readonly [number, number, number],
  [holeFine, holeMedium]: readonly [number, number],
  [shortest, longest]: readonly [number, number],
): MetricRow => ({
  d,
  pitch,
  flats,
  headHeight,
  nutHeightMax,
  washerOd,
  washerThickness,
  washerThicknessMax,
  holeFine,
  holeMedium,
  shortest,
  longest,
});

export const METRIC_ROWS: readonly MetricRow[] = [
  row([3, 0.5, 5.5], [2, 2.4], [7, 0.5, 0.55], [3.2, 3.4], [5, 30]),
  row([4, 0.7, 7], [2.8, 3.2], [9, 0.8, 0.9], [4.3, 4.5], [6, 40]),
  row([5, 0.8, 8], [3.5, 4.7], [10, 1, 1.1], [5.3, 5.5], [8, 50]),
  row([6, 1, 10], [4, 5.2], [12, 1.6, 1.8], [6.4, 6.6], [12, 60]),
  row([8, 1.25, 13], [5.3, 6.8], [16, 1.6, 1.8], [8.4, 9], [16, 80]),
  row([10, 1.5, 16], [6.4, 8.4], [20, 2, 2.2], [10.5, 11], [20, 100]),
  row([12, 1.75, 18], [7.5, 10.8], [24, 2.5, 2.7], [13, 13.5], [25, 120]),
  row([16, 2, 24], [10, 14.8], [30, 3, 3.3], [17, 17.5], [30, 150]),
  row([20, 2.5, 30], [12.5, 18], [37, 3, 3.3], [21, 22], [40, 160]),
  row([24, 3, 36], [15, 21.5], [44, 4, 4.3], [25, 26], [50, 180]),
];

const LENGTHS = [5, 6, 8, 10, 12, 16, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 180];

const provenance = (standard: string): { citation: string; note: string } => ({
  citation: `${standard} basic dimensions`,
  note: 'Bundled with llull. Entered from published tables and checked against bd_warehouse 0.4.0 (Apache-2.0), not against the standard text.',
});

const mm = (value: number): { value: number; unit: 'mm' } => ({ value, unit: 'mm' });

function family(
  id: string,
  kind: 'bolt' | 'nut' | 'washer',
  hasLength: boolean,
  sizeOf: (metric: MetricRow) => Partial<FastenerSize>,
): FastenerFamily {
  return {
    id,
    kind,
    standard: { body: 'ISO', id: id.replace(/^ISO/, 'ISO ') },
    partNumber: [
      { kind: 'literal', text: `${id}-M` },
      { kind: 'int', name: 'diameterDash' },
      ...(hasLength
        ? ([
            { kind: 'literal', text: 'x' },
            { kind: 'int', name: 'lengthDash', scale: 1, unit: 'mm' },
          ] as const)
        : []),
    ],
    ...(hasLength ? { lengthRule: { kind: 'stack_plus_nut' as const } } : {}),
    sizes: METRIC_ROWS.map((metric) => ({
      dash: String(metric.d),
      nominalDiameter: mm(metric.d),
      thread: `M${metric.d}`,
      threadsPerInch: 25.4 / metric.pitch,
      dims: {},
      ...sizeOf(metric),
    })),
    licence: 'open-data',
    provenance: provenance(id.replace(/^ISO/, 'ISO ')),
  };
}

const HOLES = {
  ...provenance('ISO 273'),
  note: 'Bundled with llull. Entered from the published table, not checked against the standard text.',
};

export const METRIC_BOLT = 'ISO4017';
export const METRIC_NUT = 'ISO4032';
export const METRIC_WASHER = 'ISO7089';

export const METRIC_FAMILIES: readonly FastenerFamily[] = [
  family(METRIC_BOLT, 'bolt', true, (metric) => {
    const from = provenance('ISO 4017');
    return {
      lengths: { values: LENGTHS.filter((length) => length >= metric.shortest && length <= metric.longest), unit: 'mm' },
      dims: {
        headDiameter: { nominal: metric.flats, unit: 'mm', provenance: from },
        acrossFlats: { nominal: metric.flats, unit: 'mm', provenance: from },
        headHeight: { nominal: metric.headHeight, unit: 'mm', provenance: from },
        clearanceHoleDiameter: { nominal: metric.holeMedium, unit: 'mm', provenance: HOLES },
      },
      holeDiameter: { min: metric.holeFine, max: metric.holeFine, unit: 'mm', provenance: HOLES },
    };
  }),
  family(METRIC_NUT, 'nut', false, (metric) => {
    const from = provenance('ISO 4032');
    return {
      dims: {
        acrossFlats: { nominal: metric.flats, unit: 'mm', provenance: from },
        height: { max: metric.nutHeightMax, unit: 'mm', provenance: from },
      },
    };
  }),
  family(METRIC_WASHER, 'washer', false, (metric) => {
    const from = provenance('ISO 7089');
    return {
      dims: {
        od: { nominal: metric.washerOd, unit: 'mm', provenance: from },
        thickness: { nominal: metric.washerThickness, max: metric.washerThicknessMax, unit: 'mm', provenance: from },
      },
    };
  }),
];
