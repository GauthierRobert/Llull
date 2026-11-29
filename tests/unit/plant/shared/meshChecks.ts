import type { Entity, MeshData, Vec3 } from '@core/model/types';
import { solidTriangles } from '@core/geometry/solidTriangles';

export function signedVolume(mesh: MeshData): number {
  let volume = 0;
  const p = (i: number): Vec3 => [
    mesh.positions[3 * i] as number,
    mesh.positions[3 * i + 1] as number,
    mesh.positions[3 * i + 2] as number,
  ];
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [p(mesh.indices[t] as number), p(mesh.indices[t + 1] as number), p(mesh.indices[t + 2] as number)];
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  return volume;
}

/** Distinct directed-edge use counts after welding vertices by position: a closed oriented 2-manifold body has {1} per direction and {2} per edge. */
export function edgeStats(mesh: MeshData): { uses: Set<number>; orientedPairs: boolean; bodies: number } {
  const key = (i: number): string =>
    mesh.positions
      .slice(3 * i, 3 * i + 3)
      .map((v) => v.toFixed(4))
      .join(',');
  const edges = new Map<string, number>();
  const directed = new Map<string, number>();
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const tri = [0, 1, 2].map((k) => key(mesh.indices[t + k] as number));
    for (let k = 0; k < 3; k++) {
      const [a, b] = [tri[k] as string, tri[(k + 1) % 3] as string];
      edges.set([a, b].sort().join('|'), (edges.get([a, b].sort().join('|')) ?? 0) + 1);
      directed.set(`${a}|${b}`, (directed.get(`${a}|${b}`) ?? 0) + 1);
    }
  }
  const parent = new Map<string, string>();
  const find = (a: string): string => {
    let root = a;
    while ((parent.get(root) ?? root) !== root) root = parent.get(root) as string;
    parent.set(a, root);
    return root;
  };
  for (const pair of edges.keys()) {
    const [a, b] = pair.split('|') as [string, string];
    parent.set(find(a), find(b));
  }
  const bodies = new Set([...edges.keys()].map((pair) => find(pair.split('|')[0] as string))).size;
  return { uses: new Set(edges.values()), orientedPairs: [...directed.values()].every((count) => count === 1), bodies };
}

/** Triangles of a solid entity as the exporters see them (core tessellation), zero-area (pole) triangles dropped. */
export function solidMesh(entity: Entity): MeshData {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const triangle of solidTriangles(entity)) {
    const [a, b, c] = triangle;
    const cross = [
      (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
      (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
      (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
    ];
    if (Math.hypot(...(cross as [number, number, number])) < 1e-9) continue;
    const base = positions.length / 3;
    positions.push(...a, ...b, ...c);
    indices.push(base, base + 1, base + 2);
  }
  return { positions, indices };
}
