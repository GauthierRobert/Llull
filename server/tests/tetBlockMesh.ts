/**
 * Hand-built C3D10 meshes for the real-CalculiX suites (no mesher): structured blocks, each hex cut into the 6 conforming Freudenthal tetrahedra, mid-edge nodes shared, the
 * lattice optionally warped (curved tool faces). Node and element ids run through one builder so several parts form one mesh.
 */

import type { FeMeshArtifact } from '@core/model/analysis';
import type { Vec3 } from '@core/model/vectors';

type MeshNode = FeMeshArtifact['nodes'][number];

/** Lattice index (i, j, k) of a node on the half-step lattice of its block: 0 .. 2 n along each axis. */
export type Lattice = readonly [number, number, number];

export interface TetBlock {
  readonly elements: number[][];
  /** Ids of the nodes whose lattice index satisfies `test`, ascending. */
  nodesWhere: (test: (at: Lattice) => boolean) => number[];
  /** `[element, face]` pairs (CalculiX C3D10 face numbers 1..4) whose three corner nodes all satisfy `test`. */
  facesWhere: (test: (at: Lattice) => boolean) => [number, number][];
}

/** CalculiX tetrahedron faces as corner positions (1-based): S1 1-2-3, S2 1-4-2, S3 2-4-3, S4 3-4-1. */
const FACE_CORNERS = [
  [0, 1, 2],
  [0, 3, 1],
  [1, 3, 2],
  [2, 3, 0],
] as const;

const AXES: readonly Vec3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
const ORDERS = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
] as const;

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export class TetMesh {
  readonly nodes: MeshNode[] = [];
  readonly blockElements: number[][] = [];

  /** Adds a block of `cells` hexes over the box `origin` + `size`, every lattice point passed through `warp`; returns it with its surface selectors. */
  addBlock(cells: Vec3, origin: Vec3, size: Vec3, warp: (point: Vec3) => Vec3 = (point) => point): TetBlock {
    const ids = new Map<string, number>();
    const lattice = new Map<number, Lattice>();
    const node = (i: number, j: number, k: number): number => {
      const key = `${i},${j},${k}`;
      let id = ids.get(key);
      if (id === undefined) {
        id = this.nodes.length + 1;
        ids.set(key, id);
        lattice.set(id, [i, j, k]);
        const at = warp([
          origin[0] + (i * size[0]) / (2 * cells[0]),
          origin[1] + (j * size[1]) / (2 * cells[1]),
          origin[2] + (k * size[2]) / (2 * cells[2]),
        ]);
        this.nodes.push([id, at[0], at[1], at[2]]);
      }
      return id;
    };
    const elements: number[][] = [];
    for (let i = 0; i < cells[0]; i++)
      for (let j = 0; j < cells[1]; j++)
        for (let k = 0; k < cells[2]; k++)
          for (const order of ORDERS) {
            const corners: Vec3[] = [[2 * i, 2 * j, 2 * k]];
            for (const axis of order) {
              const last = corners[corners.length - 1] as Vec3;
              const e = AXES[axis] as Vec3;
              corners.push([last[0] + 2 * e[0], last[1] + 2 * e[1], last[2] + 2 * e[2]]);
            }
            const [a, b, c, d] = corners as [Vec3, Vec3, Vec3, Vec3];
            const n = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
            const volume = n[0] * (d[0] - a[0]) + n[1] * (d[1] - a[1]) + n[2] * (d[2] - a[2]);
            const [p1, p2, p3, p4] = volume > 0 ? [a, b, c, d] : [a, c, b, d];
            const mid = (p: Vec3, q: Vec3): number => node((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2);
            const id = (p: Vec3): number => node(p[0], p[1], p[2]);
            elements.push([
              this.blockElements.length + elements.length + 1,
              id(p1),
              id(p2),
              id(p3),
              id(p4),
              mid(p1, p2),
              mid(p2, p3),
              mid(p3, p1),
              mid(p1, p4),
              mid(p2, p4),
              mid(p3, p4),
            ]);
          }
    this.blockElements.push(...elements);
    const at = (id: number): Lattice => lattice.get(id) ?? [-1, -1, -1];
    return {
      elements,
      nodesWhere: (test) => [...lattice.keys()].filter((id) => test(at(id))).sort((x, y) => x - y),
      facesWhere: (test) =>
        elements.flatMap((element) =>
          FACE_CORNERS.flatMap((corners, face): [number, number][] =>
            corners.every((corner) => test(at(element[1 + corner] ?? 0))) ? [[element[0] ?? 0, face + 1]] : [],
          ),
        ),
    };
  }
}
