/** sheetBendsOf and check_process relay against a registry whose flat_pattern / check_sheet_metal answer unusually (mocked: isolated suite). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandResult } from '@core/commands/types';
import { createEmptyDocument } from '@core/model/types';
import { defaultContext } from '@core/commands/context';

const answers = vi.hoisted(() => ({ flat: undefined as unknown, check: undefined as unknown }));

vi.mock('@core/commands/registry', () => ({
  execute: (_doc: unknown, name: string): CommandResult => (name === 'flat_pattern' ? answers.flat : answers.check) as CommandResult,
}));

vi.resetModules();
const { sheetBendsOf, isBendsRefusal } = await import('@cae/process/sheetBends');
const { checkProcess } = await import('@cae/process/checkProcessCommand');

const doc = createEmptyDocument();
const ok = (data: unknown): CommandResult => ({ document: doc, summary: 'ok', affected: [], data });
const unknown: CommandResult = {
  document: doc,
  summary: 'no',
  affected: [],
  rejected: true,
  error: { code: 'CMD_UNKNOWN', ids: [], paths: [], remediation: 'x' },
};
const bend = { id: 'b1', angleDeg: 90, insideRadius: 4.8 };
const refusalCode = (result: unknown): string | undefined =>
  isBendsRefusal(result as never) ? (result as CommandResult).error?.code : undefined;

beforeEach(() => {
  answers.flat = ok({ lengthUnit: 'mm', bends: [bend], provenance: { inputs: { thickness: { value: 1.6 } } } });
  answers.check = ok({ findings: [] });
});

describe('sheetBendsOf', () => {
  it('PRC_SHEET_METAL_UNAVAILABLE when flat_pattern is not a registered command', () => {
    answers.flat = unknown;
    const result = sheetBendsOf(doc, undefined, 'check_process', 'p');
    expect(isBendsRefusal(result) && result.error?.code).toBe('PRC_SHEET_METAL_UNAVAILABLE');
  });

  it('reads bends and the rule thickness; converts a non-mm length unit', () => {
    answers.flat = ok({ lengthUnit: 'in', bends: [{ ...bend, insideRadius: 1 }], provenance: { inputs: { thickness: { value: 0.1 } } } });
    const result = sheetBendsOf(doc, undefined, 'check_process', 'p');
    if (isBendsRefusal(result)) throw new Error('refused');
    expect(result.bends[0]?.insideRadius).toBeCloseTo(25.4, 9);
    expect(result.thickness).toBeCloseTo(2.54, 9);
  });

  it('refuses malformed answers with PRC_NO_BENDS instead of skipping: missing / bad lengthUnit, bad bend, none', () => {
    for (const data of [
      { bends: [bend] },
      { lengthUnit: 'kg', bends: [bend] },
      { lengthUnit: 'mm', bends: [{ id: 'b1', angleDeg: 90 }] },
      { lengthUnit: 'mm', bends: ['x'] },
      { lengthUnit: 'mm', bends: [] },
      { lengthUnit: 'mm' },
    ]) {
      answers.flat = ok(data);
      expect(refusalCode(sheetBendsOf(doc, undefined, 'check_process', 'p'))).toBe('PRC_NO_BENDS');
    }
  });

  it('no thickness in provenance gives null', () => {
    answers.flat = ok({ lengthUnit: 'mm', bends: [bend] });
    const result = sheetBendsOf(doc, undefined, 'check_process', 'p');
    expect(isBendsRefusal(result) ? null : result.thickness).toBeNull();
  });
});

describe('check_process relay', () => {
  const params = {
    id: 'p',
    material: { thickness_mm: 1.6, E: { value: 72000, unit: 'MPa', source: 's' }, yield: { value: 300, unit: 'MPa', source: 's' } },
    stressState: 'uniaxial' as const,
  };

  it('a rejected check_sheet_metal becomes the warning PRC_RELAY_FAILED quoting its code, not silence', () => {
    answers.check = { ...unknown, error: { code: 'FTR_RULE_NOT_FOUND', ids: [], paths: [], remediation: 'x' } };
    const result = checkProcess.run(doc, params, defaultContext()) as CommandResult;
    const findings = (result.data as { findings: { code: string; message: string; severity: string }[] }).findings;
    const relay = findings.find((f) => f.code === 'PRC_RELAY_FAILED');
    expect(relay).toMatchObject({ severity: 'warn' });
    expect(relay?.message).toContain('FTR_RULE_NOT_FOUND');
  });
});
