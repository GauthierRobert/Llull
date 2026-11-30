/**
 * Drive and ledger readouts of the simulation source (TR-MOV-18): `<motorId>.<quantity>` against the drive series of simulate_motion (detail 'poses'),
 * `ledger.<kind>` or `ledger.<element>/<kind>` against the cumulative energy ledger. Series are on the recorded sample grid, like the joint series.
 */

import { own, type LimitLine } from './types';

/** Quantities of a drive readout: the id suffix, the series field, the unit. */
const QUANTITIES = {
  current: { field: 'currentA', unit: 'A' },
  voltage: { field: 'voltageV', unit: 'V' },
  torque: { field: 'jointTorqueNm', unit: 'N·m' },
  shaftTorque: { field: 'shaftTorqueNm', unit: 'N·m' },
  speed: { field: 'shaftSpeedRpm', unit: 'rpm' },
  power: { field: 'electricalPowerW', unit: 'W' },
  mechanicalPower: { field: 'mechanicalPowerW', unit: 'W' },
  windingTemperature: { field: 'windingC', unit: 'C' },
} as const;

type DriveQuantity = keyof typeof QUANTITIES;

export const DRIVE_QUANTITY_NAMES: readonly string[] = Object.keys(QUANTITIES);

/** The part of `data.drives[id]` this reads (see simulate_motion, detail 'poses'). */
export interface DriveRunSlice {
  readonly series?: Readonly<Record<string, readonly number[] | undefined>>;
  readonly limits?: { readonly continuousTorqueNm?: number; readonly peakTorqueNm?: number; readonly windingMaxC?: number };
}

/** The part of `data.ledger` this reads. */
export interface LedgerSlice {
  readonly entries: readonly { readonly element: string; readonly kind: string; readonly cumulativeJ?: readonly number[] }[];
}

export const LEDGER_PREFIX = 'ledger.';

/** What an id of a readout or plot quantity refers to, by its shape alone (no run needed). */
export type DriveRef =
  | { readonly kind: 'drive'; readonly motor: string; readonly quantity: DriveQuantity }
  | { readonly kind: 'ledger'; readonly key: string };

const isQuantity = (name: string): name is DriveQuantity => Object.hasOwn(QUANTITIES, name);

/** `ledger.…` or `<motor>.<quantity>` for a motor id; null for anything else (a joint, a body, a body axis, an unknown quantity). */
export function driveRefOf(id: string, motors: Readonly<Record<string, unknown>>): DriveRef | null {
  if (id.startsWith(LEDGER_PREFIX)) return { kind: 'ledger', key: id.slice(LEDGER_PREFIX.length) };
  const dot = id.lastIndexOf('.');
  if (dot <= 0) return null;
  const [motor, quantity] = [id.slice(0, dot), id.slice(dot + 1)];
  return own(motors, motor) !== undefined && isQuantity(quantity) ? { kind: 'drive', motor, quantity } : null;
}

/** A series on the recorded sample grid, its unit and the limit lines of the quantity. */
export interface ResolvedSeries {
  readonly values: readonly number[];
  readonly unit: string;
  readonly limits: readonly LimitLine[];
}

const limitLines = (quantity: DriveQuantity, limits: DriveRunSlice['limits']): LimitLine[] => {
  if (limits === undefined) return [];
  const lines: LimitLine[] = [];
  const add = (label: string, value: number | undefined): void => {
    if (value !== undefined) lines.push({ label, value });
  };
  if (quantity === 'torque') {
    add('continuous', limits.continuousTorqueNm);
    add('peak', limits.peakTorqueNm);
  }
  if (quantity === 'windingTemperature') add('max', limits.windingMaxC);
  return lines;
};

/** The series of `ref`, or why there is none (a message for MOV_UNKNOWN_ID). `samples` is the length of the pose grid. */
export function resolveDriveRef(
  ref: DriveRef,
  id: string,
  run: { readonly drives?: Readonly<Record<string, DriveRunSlice>>; readonly ledger?: LedgerSlice | null },
  samples: number,
): ResolvedSeries | string {
  if (ref.kind === 'drive') {
    const drive = own(run.drives ?? {}, ref.motor);
    const values = drive?.series?.[QUANTITIES[ref.quantity].field];
    if (values === undefined || values.length !== samples)
      return `${id}: motor ${ref.motor} recorded no ${ref.quantity} series (it needs a datasheet motor with a drive${ref.quantity === 'windingTemperature' ? ' and thermal data' : ''})`;
    return { values, unit: QUANTITIES[ref.quantity].unit, limits: limitLines(ref.quantity, drive?.limits) };
  }
  const entries = (run.ledger?.entries ?? []).filter((entry) => entry.kind === ref.key || `${entry.element}/${entry.kind}` === ref.key);
  const series = entries.flatMap((entry) =>
    entry.cumulativeJ !== undefined && entry.cumulativeJ.length === samples ? [entry.cumulativeJ] : [],
  );
  if (series.length === 0 || series.length !== entries.length)
    return `${id}: the ledger has no cumulative series for '${ref.key}' (a kind such as copper, electrical_input, transmission_loss, or element/kind; only motor and heat entries are recorded per sample)`;
  return {
    values: Array.from({ length: samples }, (_, k) => series.reduce((sum, values) => sum + (values[k] ?? 0), 0)),
    unit: 'J',
    limits: [],
  };
}
