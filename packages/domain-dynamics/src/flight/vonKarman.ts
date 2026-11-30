/**
 * von Kármán turbulence (13 FLT M4b, MIL-HDBK-1797 / MIL-F-8785C continuous form), realised by spectral synthesis of the exact spectrum
 * (the published rational filters keep only ~75 % of the variance and miss the spectrum by up to 4 dB above ω·L/V = 10, so they are not used):
 *
 *   Φu(ω) = σ² (2τ/π) / (1 + (1.339 τω)²)^(5/6)
 *   Φv,w(ω) = σ² (τ/π) (1 + (8/3)(1.339 τω)²) / (1 + (1.339 τω)²)^(11/6)          τ = L/V, one-sided: ∫₀^∞ Φ dω = σ²
 *
 * Length convention: MIL-F-8785C (Lu = Lv = Lw = L, the 1.339 factor in all three); the MIL-HDBK-1797 form with 2Lv is the same spectrum with Lv halved.
 * Frozen field (Taylor Ω = ω / V), one-sided spectrum. Each component is a sum of the harmonics ω_k = 2πk/(N dt), k = 1 … N/2 − 1, of a
 * FIXED period N·dt = 2^17 samples (655 s): amplitude A_k with A_k² = ∫Φ over the cell of harmonic k ([0, 1.5Δω] for k = 1, so the variance below Δω lands in harmonic 1), rescaled so that
 * Σ A_k² = σ² exactly (only the < 1 % above the Nyquist frequency is folded in); Gaussian coefficients from the seeded
 * noise; one real FFT sum. Because N is fixed, sample i does not depend on the run length.
 */

import { cosTwoPi, philoxKey } from '@lib/prng';
import { pow } from '@lib/pow';
import type { Vec3 } from '@core/model/vectors';
import { gaussian } from './noise';

/** Length of the synthesised period, samples (a power of two; covers the longest run, 120 001 samples). */
const PERIOD = 131_072;

/** Von Kármán length-scale factor: the spectrum corner is at τω = 1 / 1.339. */
const SCALE = 1.339;

/** Analytic one-sided PSD (m²/s² per rad/s) of component `axis` (0 = u longitudinal, 1 and 2 = lateral / vertical) at ω rad/s. */
export function vonKarmanPsd(sigma: number, lengthM: number, airspeedMps: number, axis: 0 | 1 | 2, omega: number): number {
  const tau = lengthM / airspeedMps;
  const x = (SCALE * tau * omega) ** 2;
  return axis === 0
    ? (sigma * sigma * 2 * tau) / Math.PI / pow(1 + x, 5 / 6)
    : (sigma * sigma * tau * (1 + (8 / 3) * x)) / Math.PI / pow(1 + x, 11 / 6);
}

/** In-place radix-2 forward FFT with twiddles from the engine-independent cosine (`re`, `im` of power-of-two length). */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  const half = n / 2;
  const wr = new Float64Array(half);
  const wi = new Float64Array(half);
  for (let j = 0; j < half; j++) {
    wr[j] = cosTwoPi(j / n);
    // sin(2πu) = cos(2π(u − 1/4)), the argument kept in [0, 1)
    wi[j] = -cosTwoPi((j / n + 0.75) % 1);
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = half;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j] as number, re[i] as number];
      [im[i], im[j]] = [im[j] as number, im[i] as number];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const stride = n / len;
    for (let start = 0; start < n; start += len)
      for (let k = 0; k < len / 2; k++) {
        const c = wr[k * stride] as number;
        const s = wi[k * stride] as number;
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

/** Integral of `f` over [lo, hi] by composite Simpson with `n` (even) intervals. */
function cellIntegral(f: (omega: number) => number, lo: number, hi: number, n: number): number {
  const h = (hi - lo) / n;
  let sum = f(lo) + f(hi);
  for (let i = 1; i < n; i++) sum += f(lo + i * h) * (i % 2 === 1 ? 4 : 2);
  return (sum * h) / 3;
}

/**
 * Harmonic amplitudes A_k (k = 1 … PERIOD/2 − 1) of one unit-σ component: A_k² = ∫Φ over the cell of harmonic k ([0, 1.5Δω] for k = 1, so the variance
 * below Δω lands in harmonic 1; [(k − ½)Δω, (k + ½)Δω] above), rescaled by 1 / ΣA² (only the variance above the Nyquist frequency, < 1 %, is folded in).
 * Cells k <= 4 use 16 Simpson intervals; the others 3-point Simpson on the half-step grid, whose points are shared by neighbouring cells.
 */
function unitAmplitudes(axis: 0 | 1 | 2, lengthM: number, airspeedMps: number, dt: number): Float64Array {
  const bins = PERIOD / 2;
  const step = (2 * Math.PI) / (PERIOD * dt);
  const psd = (omega: number): number => vonKarmanPsd(1, lengthM, airspeedMps, axis, omega);
  const grid = new Float64Array(2 * bins + 2);
  for (let j = 9; j < grid.length; j++) grid[j] = psd((j * step) / 2);
  const power = new Float64Array(bins);
  let total = 0;
  for (let k = 1; k < bins; k++) {
    power[k] =
      k <= 4
        ? cellIntegral(psd, k === 1 ? 0 : (k - 0.5) * step, (k + 0.5) * step, 16)
        : (step / 6) * ((grid[2 * k - 1] as number) + 4 * (grid[2 * k] as number) + (grid[2 * k + 1] as number));
    total += power[k] as number;
  }
  return Float64Array.from(power, (p) => Math.sqrt(p / total));
}

/** Unit amplitudes by (form, L, V, dt): the lateral and vertical components share one form, and every run of a scenario reuses them. */
const AMPLITUDE_CACHE = new Map<string, Float64Array>();
const AMPLITUDE_CACHE_LIMIT = 8;

function amplitudesOf(axis: 0 | 1 | 2, lengthM: number, airspeedMps: number, dt: number): Float64Array {
  const key = `${axis === 0 ? 'u' : 'vw'}|${lengthM}|${airspeedMps}|${dt}`;
  const cached = AMPLITUDE_CACHE.get(key);
  if (cached !== undefined) return cached;
  const made = unitAmplitudes(axis, lengthM, airspeedMps, dt);
  if (AMPLITUDE_CACHE.size >= AMPLITUDE_CACHE_LIMIT) AMPLITUDE_CACHE.delete(AMPLITUDE_CACHE.keys().next().value as string);
  AMPLITUDE_CACHE.set(key, made);
  return made;
}

/** `count` (<= PERIOD) samples, every `dt` s, of the three components `[u, v, w][k]`: sigma >= 0 and lengthScaleM > 0 per component. */
export function vonKarmanSeries(
  sigma: Vec3,
  lengthScaleM: Vec3,
  airspeedMps: number,
  seed: number,
  dt: number,
  count: number,
): readonly Vec3[] {
  const key = philoxKey(seed);
  const words = new Uint32Array(4);
  const columns = ([0, 1, 2] as const).map((axis) => {
    const amp = amplitudesOf(axis, lengthScaleM[axis], airspeedMps, dt);
    const gain = sigma[axis];
    const re = new Float64Array(PERIOD);
    const im = new Float64Array(PERIOD);
    for (let k = 1; k < PERIOD / 2; k++) {
      re[k] = gain * (amp[k] as number) * gaussian(key, axis, 2 * k, words);
      im[k] = gain * (amp[k] as number) * gaussian(key, axis, 2 * k + 1, words);
    }
    fft(re, im);
    return re;
  });
  const [u, v, w] = columns as [Float64Array, Float64Array, Float64Array];
  return Array.from({ length: count }, (_, k): Vec3 => [u[k] as number, v[k] as number, w[k] as number]);
}
