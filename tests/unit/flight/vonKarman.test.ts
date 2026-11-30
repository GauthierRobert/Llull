/** von Kármán turbulence (13 FLT M4b): variance, spectrum against the analytic MIL-HDBK-1797 form, determinism, selection by `model`. */
import { describe, expect, it } from 'vitest';
import { TURBULENCE_STEP_S, drydenSeries, turbulenceSeries, type TurbulenceSpec } from '@dynamics/flight/turbulence';
import { vonKarmanPsd, vonKarmanSeries } from '@dynamics/flight/vonKarman';
import { gaussian } from '@dynamics/flight/noise';
import { philoxKey } from '@lib/prng';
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

const PINNED: number[][] = [
  [-1.30824, 0.519563, -0.794929],
  [-1.56755, 0.641682, -0.814625],
  [-1.78968, 0.311522, -0.895752],
  [-1.73701, -0.200717, -0.527352],
];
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

  // tau = 120 s: the few low harmonics carry most of the variance (single-realisation variance 0.35 to 3.8 sigma²), hence the wider tolerances
  it('keeps the in-band PSD unscaled for long time constants (band variance of the full period vs the analytic integral, tau = 20 s and 120 s)', () => {
    const period = 131_072;
    const dw = (2 * Math.PI) / (period * TURBULENCE_STEP_S);
    const simpson = (axis: 0 | 1 | 2, length: number, lo: number, hi: number): number => {
      const n = 200;
      const h = (hi - lo) / n;
      let sum = 0;
      for (let i = 0; i <= n; i++) sum += (i === 0 || i === n ? 1 : i % 2 === 1 ? 4 : 2) * vonKarmanPsd(1, length, 10, axis, lo + i * h);
      return (sum * h) / 3;
    };
    /** Integral over [lo, hi] on geometric panels (the spectrum bends within a decade of its corner). */
    const integral = (axis: 0 | 1 | 2, length: number, lo: number, hi: number): number => {
      const start = Math.max(lo, 1e-4);
      let sum = lo < start ? simpson(axis, length, lo, start) : 0;
      const panels = 400;
      const ratio = Math.exp(Math.log(hi / start) / panels);
      for (let p = 0; p < panels; p++)
        sum += simpson(axis, length, start * Math.exp(p * Math.log(ratio)), start * Math.exp((p + 1) * Math.log(ratio)));
      return sum;
    };
    for (const length of [200, 1200]) {
      const bands: [number, number][] = [
        [0, 5.5 * dw],
        [5.5 * dw, 52.5 * dw],
        [52.5 * dw, 600],
      ];
      const energy = bands.map(() => [0, 0, 0]);
      const seedsUsed = 24;
      for (let seed = 1; seed <= seedsUsed; seed++) {
        const series = vonKarmanSeries([1, 1, 1], [length, length, length], 10, seed, TURBULENCE_STEP_S, period);
        for (const axis of [0, 1, 2] as const) {
          const re = Float64Array.from(series, (row) => row[axis]);
          const im = new Float64Array(period);
          fft(re, im);
          for (let k = 1; k < period / 2; k++) {
            const band = bands.findIndex(([lo, hi]) => k * dw > lo && k * dw <= hi);
            if (band >= 0)
              (energy[band] as number[])[axis] =
                ((energy[band] as number[])[axis] as number) +
                (2 * ((re[k] as number) ** 2 + (im[k] as number) ** 2)) / period ** 2 / seedsUsed;
          }
        }
      }
      for (const axis of [0, 1, 2] as const) {
        const total = integral(axis, length, 0, 628);
        bands.forEach(([lo, hi], b) => {
          const expected = integral(axis, length, lo, Math.min(hi, 628)) / total;
          const measured = (energy[b] as number[])[axis] as number;
          expect(Math.abs(measured / expected - 1), `L ${length} axis ${axis} band ${b}: ${measured} vs ${expected}`).toBeLessThan(
            length === 200 ? (b === 0 ? 0.15 : 0.08) : b === 0 ? 0.4 : 0.1,
          );
        });
      }
    }
  });

  it('the harmonic amplitudes are the cell integrals of the analytic PSD (Gaussians divided out of the period FFT; ratios to harmonic 1 within 1e-4)', () => {
    const period = 131_072;
    const length = 200;
    const dw = (2 * Math.PI) / (period * TURBULENCE_STEP_S);
    const cell = (axis: 0 | 1 | 2, k: number): number => {
      const lo = k === 1 ? 0 : (k - 0.5) * dw;
      const hi = (k + 0.5) * dw;
      const n = 400;
      const h = (hi - lo) / n;
      let sum = 0;
      for (let i = 0; i <= n; i++) sum += (i === 0 || i === n ? 1 : i % 2 === 1 ? 4 : 2) * vonKarmanPsd(1, length, 10, axis, lo + i * h);
      return (sum * h) / 3;
    };
    const key = philoxKey(7);
    const words = new Uint32Array(4);
    const series = vonKarmanSeries([1, 1, 1], [length, length, length], 10, 7, TURBULENCE_STEP_S, period);
    for (const axis of [0, 1] as const) {
      const re = Float64Array.from(series, (row) => row[axis]);
      const im = new Float64Array(period);
      fft(re, im);
      // forward FFT of A(a cos θ + b sin θ) is N A (a − i b) / 2 at bin k
      const amplitude = (k: number): number => {
        const a = gaussian(key, axis, 2 * k, words);
        const b = gaussian(key, axis, 2 * k + 1, words);
        return (2 * ((re[k] as number) * a - (im[k] as number) * b)) / (period * (a * a + b * b));
      };
      for (const k of [2, 3, 4, 5, 9, 25, 100, 1000, 20_000]) {
        const measured = (amplitude(k) / amplitude(1)) ** 2;
        const expected = cell(axis, k) / cell(axis, 1);
        expect(Math.abs(measured / expected - 1), `axis ${axis} harmonic ${k}`).toBeLessThan(1e-4);
      }
    }
  });

  it('pins exact samples of the seed-12345 series (any change of the algorithm or the noise shows here)', () => {
    const series = turbulenceSeries(spec, 4);
    series.forEach((row, k) => row.forEach((v, axis) => expect(Number(v.toPrecision(6))).toBe(PINNED[k]?.[axis])));
  });
});
