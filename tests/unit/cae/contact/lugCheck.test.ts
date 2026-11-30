/**
 * PHY-06 lug_check: closed-form pin-loaded lug margins. Hand oracle: W 50, e 30, D 20, t 10 mm, Ftu 400, Fsu 240, Fty 300 MPa, Kt 0.9, Kbru 1.5, C 0.8 (yield Py = C Fty/Ftu Pu):
 * net tension 0.9 x 400 x 10 x 30 = 108 000 N, bearing 1.5 x 400 x 20 x 10 = 120 000 N, shear-out 240 x 2 x 10 x (30 - 10 cos 40 deg) = 107 229.7 N (governs),
 * axial yield 0.8 x (300 / 400) x 107 229.7 = 0.6 Pu.
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument as emptyDocument } from '@core/model/types';

const base = {
  geometry: { widthMm: 50, edgeMm: 30, holeDiameterMm: 20, thicknessMm: 10 },
  material: { ftuMpa: 400, ftyMpa: 300, fsuMpa: 240, source: 'unit test alloy' },
  efficiency: {
    kt: { value: 0.9, source: 'unit test chart' },
    kbru: { value: 1.5, source: 'unit test chart' },
    yieldC: { value: 0.8, source: 'unit test chart' },
  },
  loads: { axialN: 40000, source: 'unit test loads' },
  factors: { ultimate: 1.5, yield: 1.0, fitting: 1.15, source: 'unit test programme' },
};

type Data = {
  governing: string;
  axialAllowableN: number;
  areas: { netTensionMm2: number; shearOutMm2: number };
  allowablesN: { netTension: number; bearing: number; shearOut: number | null; axialYield: number | null };
  margins: { criterion: string; ms: number; unverified: boolean }[];
  status: string;
  items: { code: string }[];
};

const run = (patch: Record<string, unknown> = {}): ReturnType<typeof execute> =>
  execute(emptyDocument(), 'lug_check', { ...base, ...patch });

describe('lug_check', () => {
  it('matches the hand oracle, names the governing mode and is pure', () => {
    const doc = emptyDocument();
    const before = structuredClone(doc);
    const result = execute(doc, 'lug_check', base);
    expect(result.error).toBeUndefined();
    expect(result.document).toEqual(before);
    expect(result.affected).toEqual([]);
    const data = result.data as Data;
    const shearOut = 240 * 2 * 10 * (30 - 10 * Math.cos((40 * Math.PI) / 180));
    expect(data.areas.netTensionMm2).toBe(300);
    expect(data.allowablesN.netTension).toBeCloseTo(108000, 6);
    expect(data.allowablesN.bearing).toBeCloseTo(120000, 6);
    expect(data.allowablesN.shearOut).toBeCloseTo(shearOut, 6);
    expect(data.governing).toBe('shear_out');
    const ultimate = data.margins.find((m) => m.criterion === 'lug_axial_ultimate');
    expect(ultimate?.ms).toBeCloseTo(shearOut / (1.15 * 1.5 * 40000) - 1, 12);
    const yielded = data.margins.find((m) => m.criterion === 'lug_axial_yield');
    expect(yielded?.ms).toBeCloseTo((0.6 * shearOut) / (1.15 * 1.0 * 40000) - 1, 12);
    expect(data.margins.every((m) => m.unverified)).toBe(true);
    expect(data.items.map((i) => i.code)).toContain('CNT_LUG_METHOD_UNVERIFIED');
    expect(result.summary).toContain('not approved');
    expect(result.summary).toContain('UNVERIFIED');
    expect((data as unknown as { unverified: boolean }).unverified).toBe(true);
  });

  it('without fsuMpa the smallest of net tension and bearing governs; no yield row without yieldC', () => {
    const { yieldC: _yieldC, ...efficiency } = base.efficiency;
    const data = run({ material: { ftuMpa: 400, source: 's' }, efficiency }).data as Data;
    expect(data.governing).toBe('net_tension');
    expect(data.allowablesN.shearOut).toBeNull();
    expect(data.margins.map((m) => m.criterion)).toEqual(['lug_axial_ultimate']);
  });

  it('adds the 1.6 interaction row with a transverse load and fails negative margins', () => {
    const loads = { axialN: 40000, transverseN: 10000, transverseAllowableN: 50000, source: 's' };
    const data = run({ loads }).data as Data;
    const ra = (1.15 * 1.5 * 40000) / data.axialAllowableN;
    const rt = (1.15 * 1.5 * 10000) / 50000;
    const combined = data.margins.find((m) => m.criterion === 'lug_combined_ultimate');
    expect(combined?.ms).toBeCloseTo(1 / (ra ** 1.6 + rt ** 1.6) ** (1 / 1.6) - 1, 9);
    const heavy = run({ loads: { axialN: 90000, source: 's' } }).data as Data;
    expect(heavy.status).toBe('fail');
    expect(heavy.items.map((i) => i.code)).toContain('CNT_MS_NEGATIVE');
  });

  it.each([
    ['a hole as wide as the lug', { geometry: { ...base.geometry, holeDiameterMm: 50 } }, 'CNT_INPUT_INVALID'],
    ['an edge inside the hole radius', { geometry: { ...base.geometry, edgeMm: 10 } }, 'CNT_INPUT_INVALID'],
    ['a zero thickness', { geometry: { ...base.geometry, thicknessMm: 0 } }, 'CNT_INPUT_INVALID'],
    ['a negative strength', { material: { ...base.material, ftuMpa: -1 } }, 'CNT_INPUT_INVALID'],
    ['an empty source', { loads: { ...base.loads, source: ' ' } }, 'CNT_INPUT_INVALID'],
    ['a transverse load without its allowable', { loads: { axialN: 1, transverseN: 5, source: 's' } }, 'CNT_INPUT_INVALID'],
    ['yieldC without fty', { material: { ftuMpa: 400, source: 's' } }, 'CNT_INPUT_INVALID'],
    ['a negative yield factor', { factors: { ...base.factors, yield: -1 } }, 'CNT_INPUT_INVALID'],
    ['a zero fitting factor with an empty source', { factors: { ...base.factors, fitting: 0, source: ' ' } }, 'CNT_FACTORS_UNSET'],
    ['a zero fitting factor', { factors: { ...base.factors, fitting: 0 } }, 'CNT_FACTORS_UNSET'],
  ])('refuses %s with %s', (_label, patch, code) => {
    const result = run(patch);
    expect(result.error?.code).toBe(code);
    expect(result.document).toEqual(emptyDocument());
  });

  it('rejects params without factors through the schema', () => {
    const { factors: _factors, ...rest } = base;
    expect(execute(emptyDocument(), 'lug_check', rest).summary).toContain('invalid params');
  });
});
