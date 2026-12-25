import { describe, expect, it } from 'vitest';
import type { FeMeshArtifact } from '@core/model/analysis';
import { firstElasticFrequencyHz } from '@cae/results/eigenReport';
import { atSharpInnerCorner } from '@cae/results/sharpCorner';

type Cell = readonly [number, number, number];

/** Six tetrahedra per unit cube cell (Kuhn split), nodes shared on a 4 x 4 x 4 lattice. */
function cubes(cells: readonly Cell[], tilt = 0): { mesh: FeMeshArtifact; node: (x: number, y: number, z: number) => number } {
  const node = (x: number, y: number, z: number): number => 1 + x + 4 * y + 16 * z;
  const paths = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  const elements: number[][] = [];
  const nodes = new Map<number, [number, number, number, number]>();
  for (const cell of cells)
    for (const order of paths) {
      const at = [...cell] as [number, number, number];
      const ids = [node(...at)];
      nodes.set(node(...at), [node(...at), at[0] + tilt * at[1], at[1], at[2]]);
      for (const axis of order) {
        at[axis as 0 | 1 | 2] += 1;
        ids.push(node(...at));
        nodes.set(node(...at), [node(...at), at[0] + tilt * at[1], at[1], at[2]]);
      }
      elements.push([elements.length + 1, ...ids]);
    }
  const mesh = { nodes: [...nodes.values()], blocks: [{ entityId: 'p', type: 'C3D4', elements }] } as unknown as FeMeshArtifact;
  return { mesh, node };
}

const L: readonly Cell[] = [
  [0, 0, 0],
  [1, 0, 0],
  [2, 0, 0],
  [0, 1, 0],
  [0, 2, 0],
];

describe('atSharpInnerCorner', () => {
  it('is true on the inner edge of an L and one element away from it', () => {
    const { mesh, node } = cubes(L);
    expect(atSharpInnerCorner(mesh, node(1, 1, 0))).toBe(true);
    expect(atSharpInnerCorner(mesh, node(2, 1, 0))).toBe(true);
  });

  it('is false far from it, on outer edges, on a plain block and on a shell mesh', () => {
    const { mesh, node } = cubes(L);
    expect(atSharpInnerCorner(mesh, node(3, 1, 0))).toBe(false);
    const block = cubes([
      [0, 0, 0],
      [1, 0, 0],
    ]);
    expect(atSharpInnerCorner(block.mesh, block.node(1, 1, 1))).toBe(false);
    const shell = { ...mesh, blocks: [{ entityId: 'p', type: 'S6', elements: [[1, 1, 2, 3, 4, 5, 6]] }] } as unknown as FeMeshArtifact;
    expect(atSharpInnerCorner(shell, 1)).toBe(false);
  });
});

describe('firstElasticFrequencyHz', () => {
  it('skips the rigid-body modes, whatever rounding left of them', () => {
    expect(firstElasticFrequencyHz([0, 0, 0.002, 0.01, 0.02, 0.05, 1329, 1329.4, 3500])).toBe(1329);
    expect(firstElasticFrequencyHz([209.7, 209.8])).toBe(209.7);
    expect(firstElasticFrequencyHz([0, 0, 0, 0.001, 0.002, 0.01])).toBeUndefined();
    expect(firstElasticFrequencyHz([])).toBeUndefined();
  });
});
