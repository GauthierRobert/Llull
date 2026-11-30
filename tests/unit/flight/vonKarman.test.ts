/** von Kármán turbulence (13 FLT M4b): variance, spectrum against the analytic MIL-HDBK-1797 form, determinism, selection by `model`. */
import { describe, expect, it } from 'vitest';
import { TURBULENCE_STEP_S, drydenSeries, turbulenceSeries, type TurbulenceSpec } from '@dynamics/flight/turbulence';
import { vonKarmanPsd } from '@dynamics/flight/vonKarman';
import { windSource } from '@dynamics/flight/wind';

const spec: TurbulenceSpec = { model: 'von_karman', sigmaMps: [2, 1.5, 1], lengthScaleM: [40, 30, 20], airspeedMps: 40, seed: 12345 };

/** In-place radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j] as number, re[i] as number];
      [im[i], im[j]] = [im[j] as number, im[i] as number];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    for (let start = 0; start < n; start += len)
      for (let k = 0; k < len / 2; k++) {
        const c = Math.cos(angle * k);
        const s = Math.sin(angle * k);
        const a = start + k;
        const b = a + len / 2;
        const tr = (re[b] as number) * c - (im[b] as number) * s;
        const ti = (re[b] as number) * s + (im[b] as number) * c;
        re[b] = (re[a] as number) - tr;
        im[b] = (im[a] as number) - ti;
        re[a] = (re[a] as number) + tr;
        im[a] = (im[a] as number) + ti;
      }
  }
}

/** Welch estimate (Hann, 50 % overlap) of the one-sided PSD per rad/s at bins k = 1 .. size/2 - 1. */
function welch(x: readonly number[], dt: number, size: number): { omega: number[]; psd: number[] } {
  const window = Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  const power = window.reduce((sum, w) => sum + w * w, 0);
  const acc = new Float64Array(size / 2);
  let segments = 0;
  for (let start = 0; start + size <= x.length; start += size / 2) {
    const re = Float64Array.from({ length: size }, (_, i) => (x[start + i] as number) * (window[i] as number));
    const im = new Float64Array(size);
    fft(re, im);
    for (let k = 0; k < size / 2; k++) acc[k] = (acc[k] as number) + (re[k] as number) ** 2 + (im[k] as number) ** 2;
    segments++;
  }
  const omega: number[] = [];
  const psd: number[] = [];
  for (let k = 1; k < size / 2; k++) {
    omega.push((2 * Math.PI * k) / (size * dt));
    psd.push((2 * dt * (acc[k] as number)) / (power * segments) / (2 * Math.PI));
  }
  return { omega, psd };
}

const seeds = Array.from({ length: 12 }, (_, k) => k + 1);
const ensemble = seeds.map((seed) => turbulenceSeries({ ...spec, seed }, 120_001));
const column = (run: number, axis: 0 | 1 | 2): number[] =>
  (ensemble[run] as readonly (readonly number[])[]).map((row) => row[axis] as number);
const analytic = (axis: 0 | 1 | 2, omega: number): number =>
  vonKarmanPsd(spec.sigmaMps[axis], spec.lengthScaleM[axis], spec.airspeedMps, axis, omega);

describe('von Kármán turbulence (FLT-M4b)', () => {
  it('the analytic PSD integrates to sigma² (tail beyond 4000 rad/s < 1 %) and has the -5/3 rolloff', () => {
    for (const axis of [0, 1, 2] as const) {
      let area = 0;
      const dw = 2e-3;
      for (let w = dw / 2; w < 4000; w += dw) area += analytic(axis, w) * dw;
      expect(Math.abs(area / spec.sigmaMps[axis] ** 2 - 1)).toBeLessThan(0.02);
      expect(Math.log(analytic(axis, 4000) / analytic(axis, 2000)) / Math.log(2)).toBeCloseTo(-5 / 3, 2);
    }
  });

  it('the series variance equals sigma² (each realisation within 40 %: a 600 s record holds few independent low-frequency harmonics; pooled over 12 within 5 %) with zero mean', () => {
    for (const axis of [0, 1, 2] as const) {
      const variances = seeds.map((_, run) => {
        const x = column(run, axis);
        const mean = x.reduce((sum, value) => sum + value, 0) / x.length;
        return x.reduce((sum, value) => sum + (value - mean) ** 2, 0) / x.length;
      });
      const sigma2 = spec.sigmaMps[axis] ** 2;
      for (const variance of variances) expect(Math.abs(variance / sigma2 - 1)).toBeLessThan(0.4);
      expect(Math.abs(variances.reduce((sum, v) => sum + v, 0) / variances.length / sigma2 - 1)).toBeLessThan(0.05);
    }
  });

  it('the Welch spectrum follows the analytic von Kármán PSD over 0.3 to 100 rad/s (ensemble log-mean within 4 %, every bin within a factor 1.6: chi-square scatter of 70 averages)', () => {
    const size = 32768;
    for (const axis of [0, 1, 2] as const) {
      const estimates = seeds.map((_, run) => welch(column(run, axis), TURBULENCE_STEP_S, size));
      const omega = (estimates[0] as { omega: number[] }).omega;
      const mean = omega.map((_, i) => estimates.reduce((sum, e) => sum + (e.psd[i] as number), 0) / estimates.length);
      const band = omega.map((w, i) => ({ w, p: mean[i] as number })).filter(({ w }) => w >= 0.3 && w <= 100);
      expect(band.length).toBeGreaterThan(1000);
      const logRatio = band.reduce((sum, { w, p }) => sum + Math.log(p / analytic(axis, w)), 0) / band.length;
      expect(Math.abs(Math.exp(logRatio) - 1)).toBeLessThan(0.04);
      for (const { w, p } of band) {
        expect(p / analytic(axis, w)).toBeGreaterThan(1 / 1.6);
        expect(p / analytic(axis, w)).toBeLessThan(1.6);
      }
    }
  });

  it('is deterministic per seed, independent of the run length, and sigma 0 gives still air', () => {
    expect(turbulenceSeries(spec, 500)).toEqual(turbulenceSeries(spec, 500));
    expect(turbulenceSeries({ ...spec, seed: 12346 }, 500)).not.toEqual(turbulenceSeries(spec, 500));
    expect(turbulenceSeries(spec, 1000).slice(0, 500)).toEqual(turbulenceSeries(spec, 500));
    expect(turbulenceSeries({ ...spec, sigmaMps: [0, 0, 0] }, 50).every((row) => row.every((value) => value === 0))).toBe(true);
    expect(turbulenceSeries(spec, 0)).toHaveLength(2);
    expect(turbulenceSeries(spec, 10_000_000)).toHaveLength(120_001);
  });

  it('model selects the spectrum: absent and "dryden" are the Dryden series (unchanged), "von_karman" a different one; the wind source follows it', () => {
    const { model: _model, ...plain } = spec;
    expect(turbulenceSeries(plain, 300)).toEqual(drydenSeries(plain, 300));
    expect(turbulenceSeries({ ...plain, model: 'dryden' }, 300)).toEqual(drydenSeries(plain, 300));
    expect(turbulenceSeries(spec, 300)).not.toEqual(drydenSeries(plain, 300));
    const series = turbulenceSeries(spec, Math.ceil(5 / TURBULENCE_STEP_S) + 2);
    expect(windSource({ steady: [0, 0, 0], gusts: [], turbulence: spec }, 5)(100 * TURBULENCE_STEP_S)[1]).toBeCloseTo(
      series[100]?.[1] as number,
      12,
    );
  });
});
