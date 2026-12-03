/** Mode shapes of a spin sweep (14 FLL-D27): split the spun modal steps off the parsed `.frd` and reduce them to MAC matrices between adjacent speeds. */

import type { FeResultsArtifact } from '@core/model/analysis';

type Steps = FeResultsArtifact['steps'];
type Matrix = readonly (readonly number[])[];

const MAC_DECIMALS = 1e6;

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

export interface SpinSplit {
  readonly steps: Steps;
  /** MAC matrices between adjacent steps (absent when the shapes are not usable). */
  readonly spinMac?: readonly Matrix[];
  /** Nodes the MAC is computed over (those the unspun and the spun sets share). */
  readonly spinMacNodes?: number;
  /** Per step (unspun first): 0-based modes without usable nodal translation. */
  readonly spinShapeless?: readonly (readonly number[])[];
}

/**
 * Split the result sets of a spin sweep: the sets of the first CalculiX step (the unspun modes) stay in `steps`, the sets of each later modal step become one MAC matrix against the step before.
 * @invariant without a sweep (`speeds` 0) the steps pass through; with one, `steps` holds the unspun sets only, so mode k of every reader is the unspun mode k; the MAC runs over the nodes the unspun
 *   sets share with the spun sets (the spun steps write a node sample, `spinMacSample`), id-sorted
 * @invariant the MAC row / column of a shapeless mode is 0 (its noise must not steer the pairing of the others)
 * @failure the file holds other than `speeds` later modal steps, or a step with another number of modes / no displacement / no common node -> `steps` is still the unspun sets, `spinMac` is undefined
 */
export function splitSpinResults(steps: Steps, speeds: number): SpinSplit {
  if (speeds === 0) return { steps };
  const first = steps[0]?.step;
  if (first === undefined) return { steps };
  const groups = new Map<number, Steps[number][]>();
  for (const set of steps) groups.set(set.step, [...(groups.get(set.step) ?? []), set]);
  const unspun = groups.get(first) ?? [];
  const spun = [...groups.values()].filter((sets) => sets !== unspun);
  if (spun.length !== speeds) return { steps: unspun };
  const ordered = [unspun, ...spun];
  const sampled = spun[0]?.[0]?.fields['DISP']?.values;
  const nodes = Object.keys(unspun[0]?.fields['DISP']?.values ?? {})
    .filter((node) => sampled !== undefined && Object.hasOwn(sampled, node))
    .sort((a, b) => Number(a) - Number(b));
  const shapes = ordered.map((sets) => sets.map((set) => shapeVector(set, nodes)));
  const complete = shapes.every((group) => group.length === shapes[0]?.length && group.every((shape) => shape !== null));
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
  return { steps: unspun, spinMac, spinMacNodes: nodes.length, spinShapeless: shapeless };
}
