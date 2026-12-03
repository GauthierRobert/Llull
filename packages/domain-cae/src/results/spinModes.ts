/** Mode shapes of a spin sweep (14 FLL-D27): split the spun modal steps off the parsed `.frd` and reduce them to MAC matrices between adjacent speeds. */

import type { FeResultsArtifact } from '@core/model/analysis';
import { hypotOf } from '@lib/hypotOf';

type Steps = FeResultsArtifact['steps'];
type Matrix = readonly (readonly number[])[];

const MAC_DECIMALS = 1e6;

/**
 * llull default (AF-31, FLL-D38; reported in data.sweep.extraction): the perturbation `*FREQUENCY` step of a plain (not gyroscopic) spin sweep requests this many modes more than the case's `modes`
 * (the unspun step 1 keeps `modes`, and so does a gyroscopic sweep: its CORIOLIS step silently loses a mode with a margin, measured). The extra modes let the MAC pairing see the mode that enters the set.
 */
export const SPIN_EXTRA_MODES = 2;

/** Displacement of one mode set as one vector over the given nodes (D1, D2, D3 of `DISP` per node; a node the set lacks counts as zero). */
function shapeVector(set: Steps[number], nodes: readonly string[]): Float64Array | null {
  const field = set.fields['DISP'];
  if (field === undefined) return null;
  const width = Math.min(3, field.components.length);
  const vector = new Float64Array(nodes.length * width);
  nodes.forEach((node, index) => {
    const values = field.values[node];
    for (let component = 0; component < width; component += 1) vector[index * width + component] = values?.[component] ?? 0;
  });
  return vector;
}

const dot = (a: Float64Array, b: Float64Array): number => {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) sum += (a[index] ?? Number.NaN) * (b[index] ?? Number.NaN);
  return sum;
};

/**
 * Plain (unweighted) Modal Assurance Criterion between two sets of mode shapes, `mac[i][j] = (a_i . b_j)^2 / ((a_i . a_i)(b_j . b_j))`, rounded to six decimals; a zero shape gives 0.
 * @invariant no mass weighting: the mass matrix is not in the results (the `.frd` carries nodal displacements only), so the dot product is over the nodal translations; a mesh that is much finer where a mode moves weights that region more
 */
export function macMatrix(from: readonly Float64Array[], to: readonly Float64Array[]): Matrix {
  const [fromNorms, toNorms] = [from.map((shape) => dot(shape, shape)), to.map((shape) => dot(shape, shape))];
  return from.map((a, row) =>
    to.map((b, column) => {
      const scale = (fromNorms[row] ?? Number.NaN) * (toNorms[column] ?? Number.NaN);
      const product = dot(a, b);
      return scale > 0 ? Math.round(((product * product) / scale) * MAC_DECIMALS) / MAC_DECIMALS : 0;
    }),
  );
}

/**
 * llull default (reported in the spec, FLL-D33): a mode shape whose norm over the compared nodes is below this fraction of the largest norm of its step has no usable nodal translation
 * (a beam torsion mode: ccx writes the section-averaged translation, about zero), so its MAC is noise and it is not trackable.
 */
const SHAPELESS_RELATIVE_NORM = 1e-3;

/** Indices (0-based) of the shapes whose norm is below SHAPELESS_RELATIVE_NORM times the largest norm of the group. */
export function shapelessModes(shapes: readonly Float64Array[]): number[] {
  const norms = shapes.map((shape) => Math.sqrt(dot(shape, shape)));
  const largest = norms.reduce((best, value) => Math.max(best, value), 0);
  return norms.flatMap((norm, index) => (norm > SHAPELESS_RELATIVE_NORM * largest ? [] : [index]));
}

/**
 * llull default (AF-31, reported in data.eigen.spin[].whirlTolerances): a complex mode counts as a whirl, with a sense, when its orbit is at least this fraction circular. Purity is 1 for a circular orbit, 0 for a standing
 * (linear) one and for axial / torsional modes, so 0.5 keeps ellipses of axis ratio above about 0.17 (purity 2ab/(a^2+b^2)) and drops the standing / non-orbiting modes.
 */
export const WHIRL_PURITY_MIN = 0.5;

type Whirl = { readonly s: -1 | 0 | 1; readonly purity: number };

/**
 * Sense and purity of every CORIOLIS complex mode of one speed, from the magnitude / phase `PDISP` set (MAG1..3 then PHA1..3 degrees, `U = MAG e^(i PHA)`, ccx convention x(t) = Re(U e^(i w t))).
 * @invariant S = sum over nodes of (Im(Uy conj Uz), Im(Uz conj Ux), Im(Ux conj Uy)) . axis is the net area rate of the orbits about the axis (> 0: counter-clockwise about +axis, the sense of a positive spin), T = sum of |U|^2 - |U . axis|^2
 *   the in-plane amplitude, purity = 2 |S| / T (1 circular, 0 linear); s = sign(S) when purity >= WHIRL_PURITY_MIN, else 0. Measured on ccx 2.21: a point-mass-like rotor gives the co-rotating (s +1) mode at f - spin and the counter-rotating at f + spin
 * @failure a set without PDISP or with fewer than 6 components -> null
 */
function whirlOfSet(set: Steps[number], axis: readonly number[]): Whirl | null {
  const field = set.fields['PDISP'];
  if (field === undefined || field.components.length < 6) return null;
  let [net, planar] = [0, 0];
  for (const values of Object.values(field.values)) {
    const u = [0, 1, 2].map((k) => {
      const [magnitude, phase] = [values[k] ?? Number.NaN, ((values[k + 3] ?? Number.NaN) * Math.PI) / 180];
      return { re: magnitude * Math.cos(phase), im: magnitude * Math.sin(phase) };
    });
    // Im(a conj b) = a.im b.re - a.re b.im
    const orbit = (a: { re: number; im: number } | undefined, b: { re: number; im: number } | undefined): number =>
      a === undefined || b === undefined ? 0 : a.im * b.re - a.re * b.im;
    net +=
      orbit(u[1], u[2]) * (axis[0] ?? Number.NaN) +
      orbit(u[2], u[0]) * (axis[1] ?? Number.NaN) +
      orbit(u[0], u[1]) * (axis[2] ?? Number.NaN);
    const along = u.reduce(
      (sum, part, k) => ({ re: sum.re + part.re * (axis[k] ?? Number.NaN), im: sum.im + part.im * (axis[k] ?? Number.NaN) }),
      { re: 0, im: 0 },
    );
    planar += u.reduce((sum, part) => sum + part.re * part.re + part.im * part.im, 0) - (along.re * along.re + along.im * along.im);
  }
  const purity = planar > 0 ? Math.min(1, (2 * Math.abs(net)) / planar) : 0;
  return { s: purity >= WHIRL_PURITY_MIN && net !== 0 ? (net > 0 ? 1 : -1) : 0, purity: Math.round(purity * MAC_DECIMALS) / MAC_DECIMALS };
}

export interface SpinSplit {
  readonly steps: Steps;
  /** MAC matrices between adjacent steps (absent when the shapes are not usable). */
  readonly spinMac?: readonly Matrix[];
  /** Nodes the MAC is computed over (those the unspun and the spun sets share). */
  readonly spinMacNodes?: number;
  /** Per step (unspun first): 0-based modes without usable nodal translation. */
  readonly spinShapeless?: readonly (readonly number[])[];
  /** Per swept speed, per CORIOLIS complex mode: sense and purity of its orbit (gyroscopic sweeps with a readable whirl set at every speed). */
  readonly spinWhirl?: readonly (readonly Whirl[])[];
}

/**
 * Split the result sets of a spin sweep: the sets of the first CalculiX step (the unspun modes) stay in `steps`, the sets of each later modal step become one MAC matrix against the step before.
 * @invariant without a sweep (`speeds` 0) the steps pass through; with one, `steps` holds the unspun sets only, so mode k of every reader is the unspun mode k; the MAC runs over the nodes the unspun
 *   sets share with the spun sets (the spun steps write a node sample, `spinMacSample`), id-sorted
 * @invariant the MAC row / column of a shapeless mode is 0 (its noise must not steer the pairing of the others)
 * @invariant the spun steps hold `modes + SPIN_EXTRA_MODES` sets (gyroscopic sweeps and older files: `modes`), the same at every speed and at least the unspun count: `spinMac[0]` is unspun x spun (rectangular), the later matrices spun x spun; nothing is truncated here (the pairing in `trackModes` keeps the lines that start at an unspun mode)
 * @failure the file holds other than `speeds` later modal steps, or a step with another number of modes (spun steps differing, or fewer than the unspun) / no displacement / no common node -> `steps` is still the unspun sets, `spinMac` is undefined
 */
export function splitSpinResults(steps: Steps, speeds: number, whirlAxis?: readonly number[]): SpinSplit {
  if (speeds === 0) return { steps };
  const first = steps[0]?.step;
  if (first === undefined) return { steps };
  const groups = new Map<number, Steps[number][]>();
  for (const set of steps) groups.set(set.step, [...(groups.get(set.step) ?? []), set]);
  const unspun = groups.get(first) ?? [];
  const later = [...groups.values()].filter((sets) => sets !== unspun);
  const length = whirlAxis === undefined ? 0 : hypotOf([...whirlAxis]);
  const gyroscopic = whirlAxis !== undefined && length > 0;
  const axis = gyroscopic ? whirlAxis.map((component) => component / length) : [];
  if (later.length !== (gyroscopic ? 2 * speeds : speeds)) return { steps: unspun };
  const spun = gyroscopic ? later.filter((_, index) => index % 2 === 0) : later;
  const whirls = gyroscopic ? later.filter((_, index) => index % 2 === 1).map((sets) => sets.map((set) => whirlOfSet(set, axis))) : [];
  const spinWhirl = whirls.every((list) => list.every((whirl) => whirl !== null))
    ? whirls.map((list) => list.filter((whirl): whirl is Whirl => whirl !== null))
    : undefined;
  const ordered = [unspun, ...spun];
  const sampled = spun[0]?.[0]?.fields['DISP']?.values;
  const nodes = Object.keys(unspun[0]?.fields['DISP']?.values ?? {})
    .filter((node) => sampled !== undefined && Object.hasOwn(sampled, node))
    .sort((a, b) => Number(a) - Number(b));
  const shapes = ordered.map((sets) => sets.map((set) => shapeVector(set, nodes)));
  const spunCount = (shapes[1] ?? []).length;
  const complete =
    spunCount >= (shapes[0] ?? []).length &&
    shapes.every((group, index) => (index === 0 || group.length === spunCount) && group.every((shape) => shape !== null));
  if (!complete || nodes.length === 0) return { steps: unspun };
  const vectors = shapes.map((group) => group.filter((shape): shape is Float64Array => shape !== null));
  const shapeless = vectors.map(shapelessModes);
  const spinMac = vectors
    .slice(1)
    .map((group, index) =>
      macMatrix(vectors[index] ?? [], group).map((line, row) =>
        line.map((value, column) => ((shapeless[index] ?? []).includes(row) || (shapeless[index + 1] ?? []).includes(column) ? 0 : value)),
      ),
    );
  return {
    steps: unspun,
    spinMac,
    spinMacNodes: nodes.length,
    spinShapeless: shapeless,
    ...(spinWhirl === undefined || !gyroscopic ? {} : { spinWhirl }),
  };
}
