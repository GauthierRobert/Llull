/** The bends of a 07 sheet-metal part, read ONLY through `execute(doc, 'flat_pattern', { id })` (TR-PRC-03): no `@mfg` import, no model internals. */

import { execute } from '@core/commands/registry';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { convertValue, isUnitFailure } from '@lib/quantity';
import { isRecord } from '@lib/isRecord';
import { refusePrc } from './codes';

interface SheetBend {
  readonly id: string;
  /** Angle the bend is formed through, degrees. */
  readonly angleDeg: number;
  /** Inside radius of the finished bend, mm. */
  readonly insideRadius: number;
}

/** A bend the pure-bending model does not describe: a hem (07 `hem` id set) or a sharp bend (inside radius 0). */
interface OutsideBend {
  readonly id: string;
  readonly reason: 'hem' | 'sharp';
}

export interface SheetBends {
  readonly partId: string;
  /** Bends the springback model applies to. */
  readonly bends: readonly SheetBend[];
  /** Bends left out of every row, each reported as PRC_BEND_OUTSIDE_MODEL. */
  readonly outside: readonly OutsideBend[];
  /** Sheet thickness from the 07 rule, mm; null when flat_pattern did not report it. */
  readonly thickness: number | null;
}

const asNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

const toMm = (value: number, unit: string): number | null => {
  const converted = convertValue(value, unit, 'mm');
  return isUnitFailure(converted) ? null : converted.value;
};

const thicknessOf = (data: Record<string, unknown>, unit: string): number | null => {
  const provenance = data['provenance'];
  const inputs = isRecord(provenance) ? provenance['inputs'] : undefined;
  const entry = isRecord(inputs) ? inputs['thickness'] : undefined;
  const value = isRecord(entry) ? asNumber(entry['value']) : null;
  return value === null ? null : toMm(value, unit);
};

/**
 * @invariant a hem or a zero-radius bend is listed in `outside`, never in `bends`
 * @failure the 07 plugin is not installed -> PRC_SHEET_METAL_UNAVAILABLE; not a developable sheet part / unknown id / no bends / a malformed flat_pattern answer
 *   (missing lengthUnit, a bend without id, angle or radius) -> PRC_NO_BENDS (the 07 code or the defect is quoted)
 */
export function sheetBendsOf(doc: CadDocument, ctx: ExecutionContext | undefined, command: string, id: string): SheetBends | CommandResult {
  const flat = execute(doc, 'flat_pattern', { id }, ctx);
  if (flat.error?.code === 'CMD_UNKNOWN')
    return refusePrc(doc, command, 'PRC_SHEET_METAL_UNAVAILABLE', 'the sheet-metal plugin (flat_pattern) is not installed', [id], ['id']);
  const data: unknown = flat.data;
  if (flat.rejected === true || !isRecord(data) || !Array.isArray(data['bends']))
    return refusePrc(
      doc,
      command,
      'PRC_NO_BENDS',
      `'${id}' is not a developable sheet-metal part (${flat.error?.code ?? flat.summary})`,
      [id],
      ['id'],
    );
  const unit = data['lengthUnit'];
  const malformed = (what: string): CommandResult =>
    refusePrc(doc, command, 'PRC_NO_BENDS', `flat_pattern answer is malformed: ${what}`, [id], ['id']);
  if (typeof unit !== 'string' || toMm(1, unit) === null) return malformed('lengthUnit missing or not a length');
  const bends: SheetBend[] = [];
  const outside: OutsideBend[] = [];
  for (const [index, raw] of (data['bends'] as unknown[]).entries()) {
    const angle = isRecord(raw) ? asNumber(raw['angleDeg']) : null;
    const radius = isRecord(raw) ? asNumber(raw['insideRadius']) : null;
    if (!isRecord(raw) || typeof raw['id'] !== 'string' || angle === null || radius === null) return malformed(`bend ${index} malformed`);
    const radiusMm = toMm(radius, unit);
    if (radiusMm === null) return malformed(`bend ${index} radius is not a length`);
    if (typeof raw['hem'] === 'string') outside.push({ id: raw['id'], reason: 'hem' });
    else if (radiusMm <= 0) outside.push({ id: raw['id'], reason: 'sharp' });
    else bends.push({ id: raw['id'], angleDeg: angle, insideRadius: radiusMm });
  }
  if (bends.length + outside.length === 0) return refusePrc(doc, command, 'PRC_NO_BENDS', `sheet part '${id}' has no bends`, [id], ['id']);
  return { partId: id, bends, outside, thickness: thicknessOf(data, unit) };
}

export const isBendsRefusal = (value: SheetBends | CommandResult): value is CommandResult => 'summary' in value;
