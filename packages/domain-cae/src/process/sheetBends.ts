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

export interface SheetBends {
  readonly partId: string;
  readonly bends: readonly SheetBend[];
  /** Sheet thickness from the 07 rule, mm; null when flat_pattern did not report it. */
  readonly thickness: number | null;
}

const asNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

const toMm = (value: number, unit: unknown): number | null => {
  const converted = convertValue(value, typeof unit === 'string' ? unit : 'mm', 'mm');
  return isUnitFailure(converted) ? null : converted.value;
};

const thicknessOf = (data: Record<string, unknown>): number | null => {
  const provenance = data['provenance'];
  const inputs = isRecord(provenance) ? provenance['inputs'] : undefined;
  const entry = isRecord(inputs) ? inputs['thickness'] : undefined;
  const value = isRecord(entry) ? asNumber(entry['value']) : null;
  return value === null || !isRecord(entry) ? null : toMm(value, entry['unit']);
};

/**
 * @failure the 07 plugin is not installed -> PRC_SHEET_METAL_UNAVAILABLE; not a developable sheet part / unknown id / no bends -> PRC_NO_BENDS (the 07 code is quoted)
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
  const bends: SheetBend[] = [];
  for (const raw of data['bends'] as unknown[]) {
    if (!isRecord(raw)) continue;
    const angle = asNumber(raw['angleDeg']);
    const radius = asNumber(raw['insideRadius']);
    const radiusMm = radius === null ? null : toMm(radius, unit);
    if (typeof raw['id'] === 'string' && angle !== null && radiusMm !== null)
      bends.push({ id: raw['id'], angleDeg: angle, insideRadius: radiusMm });
  }
  if (bends.length === 0) return refusePrc(doc, command, 'PRC_NO_BENDS', `sheet part '${id}' has no bends`, [id], ['id']);
  const thickness = thicknessOf(data);
  return { partId: id, bends, thickness };
}

export const isBendsRefusal = (value: SheetBends | CommandResult): value is CommandResult => 'summary' in value;
