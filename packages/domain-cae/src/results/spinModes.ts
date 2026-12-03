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
 * Split the result sets of a spin sweep: the sets of the first CalculiX step (the unspun modes) stay in `steps`, the sets of each later modal step become one MAC matrix against the step before.
 * @invariant without a sweep (`speeds` 0) the steps pass through; with one, `steps` holds the unspun sets only, so mode k of every reader is the unspun mode k
 * @failure the file holds other than `speeds` later modal steps, or a step with another number of modes / no displacement -> `steps` is still the unspun sets, `spinMac` is undefined
 */
export function splitSpinResults(steps: Steps, speeds: number): { readonly steps: Steps; readonly spinMac?: readonly Matrix[] } {
  if (speeds === 0) return { steps };
  const first = steps[0]?.step;
  if (first === undefined) return { steps };
  const groups = new Map<number, Steps[number][]>();
  for (const set of steps) groups.set(set.step, [...(groups.get(set.step) ?? []), set]);
  const unspun = groups.get(first) ?? [];
  const spun = [...groups.values()].filter((sets) => sets !== unspun);
  if (spun.length !== speeds) return { steps: unspun };
  const ordered = [unspun, ...spun];
  const nodes = Object.keys(unspun[0]?.fields['DISP']?.values ?? {});
  const shapes = ordered.map((sets) => sets.map((set) => shapeVector(set, nodes)));
  const complete = shapes.every((group) => group.length === shapes[0]?.length && group.every((shape) => shape !== null));
  if (!complete || nodes.length === 0) return { steps: unspun };
  const vectors = shapes.map((group) => group.filter((shape): shape is Float64Array => shape !== null));
  return { steps: unspun, spinMac: vectors.slice(1).map((group, index) => macMatrix(vectors[index] ?? [], group)) };
}
