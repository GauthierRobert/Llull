/** Curved-edge selection on a stadium outline (a long straight side tangent to an arc) and noise on a straight edge (UNSTRUCTURED_SPEC §17). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type MeshSolidEntity } from '@core/model/types';
import type { FeMeshArtifact } from '@core/model/analysis';
import type { Triangle } from '@core/geometry/triangleQueries';
import { meshDomainOf, isMeshRefusal } from '@cae/topology/meshDomain';
import { meshRegionMasks } from '@cae/topology/meshRegions';
import { featureSegments, nearestFeatureEdge, type FeatureChain, type FeatureEdge } from '@cae/topology/meshEdgeRegion';

type V = [number, number, number];
const HEIGHT = 2;
const RADIUS = 2;

/** Convex prism over a CCW profile, z in [0, h], outward oriented. */
function prism(profile: [number, number][], h: number): Triangle[] {
  const n = profile.length;
  const cx = profile.reduce((sum, p) => sum + p[0], 0) / n;
  const cy = profile.reduce((sum, p) => sum + p[1], 0) / n;
  const at = (p: [number, number], z: number): V => [p[0], p[1], z];
  return profile.flatMap((a, i) => {
    const b = profile[(i + 1) % n] as [number, number];
    return [
      [[cx, cy, 0], at(b, 0), at(a, 0)],
      [[cx, cy, h], at(a, h), at(b, h)],
      [at(a, 0), at(b, 0), at(b, h)],
      [at(a, 0), at(b, h), at(a, h)],
    ] as Triangle[];
  });
}

/** Stadium outline: straight sides of length `side`, semicircles of RADIUS with `steps` chords each, CCW; `pitch` splits the sides. */
function stadium(side: number, steps: number, pitch: number): [number, number][] {
  const out: [number, number][] = [];
  for (let k = 0; k <= steps; k += 1) {
    const a = -Math.PI / 2 + (Math.PI * k) / steps;
    out.push([side + RADIUS * Math.cos(a), RADIUS * Math.sin(a)]);
  }
  for (let x = side - pitch; x > 0; x -= pitch) out.push([x, RADIUS]);
  for (let k = 0; k <= steps; k += 1) {
    const a = Math.PI / 2 + (Math.PI * k) / steps;
    out.push([RADIUS * Math.cos(a), RADIUS * Math.sin(a)]);
  }
  for (let x = pitch; x < side; x += pitch) out.push([x, -RADIUS]);
  return out;
}

describe('edgesNear on a stadium rim with a long straight side', () => {
  for (const side of [5, 20, 100]) {
    it(`selects exactly the rim elements, not the layer one unit inside it (straight side ${side})`, () => {
      const rim = stadium(side, 32, 5).map(([x, y]) => [x, y, HEIGHT] as V);
      const inward = (p: V, depth: number, z: number): V => {
        const [cx, cy] = [side / 2, 0];
        const length = Math.hypot(cx - p[0], cy - p[1]);
        return [p[0] + ((cx - p[0]) / length) * depth, p[1] + ((cy - p[1]) / length) * depth, z];
      };
      const nodes: V[] = [];
      const index = (p: V): number => nodes.push(p);
      const ring = rim.map((p) => index(p));
      const inner = rim.map((p) => index(inward(p, 1, HEIGHT)));
      const low = rim.map((p) => index(inward(p, 1, HEIGHT - 1)));
      const deep = rim.map((p) => index(inward(p, 2, HEIGHT)));
      const rows: number[][] = [];
      const count = rim.length;
      for (let i = 0; i < count; i += 1)
        rows.push([ring[i] as number, ring[(i + 1) % count] as number, inner[i] as number, low[i] as number]);
      // distractors: two nodes one unit inside the rim along it, nowhere near the rim
      for (let i = 0; i < count; i += 1)
        rows.push([inner[i] as number, inner[(i + 1) % count] as number, low[i] as number, deep[i] as number]);
      const added = execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1] });
      const id = added.affected[0] ?? '';
      const triangles = prism(stadium(side, 16, 5), HEIGHT);
      const solid: MeshSolidEntity = {
        ...(added.document.entities[id] as MeshSolidEntity),
        kind: 'mesh',
        position: [0, 0, 0],
        mesh: { positions: triangles.flat(2), indices: triangles.flatMap((_, n) => [3 * n, 3 * n + 1, 3 * n + 2]) },
      };
      const mesh: FeMeshArtifact = {
        kind: 'fe_mesh',
        unitSystem: 'N-mm-t-s',
        mesher: 'test-stadium',
        mesherVersion: '1',
        inputHash: 'x',
        nodes: nodes.map((p, n) => [n + 1, p[0], p[1], p[2]]),
        blocks: [{ type: 'C3D4', entityId: id, elements: rows.map((row, n) => [n + 1, ...row.map((node) => node)]) }],
        nodeSets: {},
        faceSets: {},
        targets: {},
      };
      const domain = meshDomainOf(mesh, [id]);
      if (isMeshRefusal(domain)) throw new Error(domain.message);
      const out = meshRegionMasks(
        { ...added.document, entities: { ...added.document.entities, [id]: solid } },
        domain,
        1,
        [
          {
            kind: 'target',
            target: { entityId: id, edgesNear: [[side + RADIUS * Math.cos(0.4), RADIUS * Math.sin(0.4), HEIGHT]] },
            depthVoxels: 1,
          },
        ],
        0,
      );
      if ('error' in out) throw new Error(out.error);
      const found = [...out.mask].flatMap((flag, e) => (flag === 1 ? [e] : []));
      expect(found).toEqual(Array.from({ length: count }, (_, e) => e));
    });
  }
});

describe('noise on a straight edge', () => {
  it('keeps a box edge in three jittered pieces straight, with its full range', () => {
    const jitter = (value: number, k: number): number => value + 1e-5 * 12 * Math.sin(1.7 * k + value);
    const edge: V[] = [0, 4, 8, 12].map((x, k) => [x, jitter(0, k), jitter(0, k + 9)] as V);
    const top = (x: number): V => [x, 3, 0];
    // a 12 x 3 slab: the jittered edge is its bottom front edge
    const corner = (a: V, b: V, c: V): Triangle => [a, b, c];
    const triangles: Triangle[] = [
      corner(edge[0] as V, edge[3] as V, top(12)),
      corner(edge[0] as V, top(12), top(0)),
      corner(edge[0] as V, [0, 0, 3], edge[3] as V),
      corner(edge[3] as V, [0, 0, 3], [12, 0, 3]),
      ...[0, 1, 2].flatMap((k) => [corner(edge[k] as V, edge[k + 1] as V, [edge[k + 1]![0], 0, 3] as V)]),
    ];
    const found = nearestFeatureEdge(featureSegments(triangles, 12), [6, 0, 0], { reach: 5, tolerance: 1e-3, scale: 12 });
    expect(typeof found === 'string' || 'measure' in found).toBe(false);
    const straight = found as FeatureEdge;
    expect(straight.range[1] - straight.range[0]).toBeGreaterThan(11.9);
  });
});

describe('a single chord per rounded corner', () => {
  /** Hexagon of straight sides 5 whose six corners are arcs of radius 2 and 60 degrees, each shown by ONE chord; the sides are split in `pieces`. */
  function hexagon(pieces: number): { profile: [number, number][]; arcs: [number, number][] } {
    const profile: [number, number][] = [];
    const arcs: [number, number][] = [];
    const phi = Math.PI / 3;
    const centre = (k: number): [number, number] => [
      (2.5 / Math.sin(phi / 2)) * Math.cos(k * phi + phi / 2),
      (2.5 / Math.sin(phi / 2)) * Math.sin(k * phi + phi / 2),
    ];
    const pointOf = (k: number, angle: number): [number, number] => [
      centre(k)[0] + RADIUS * Math.cos(angle),
      centre(k)[1] + RADIUS * Math.sin(angle),
    ];
    for (let k = 0; k < 6; k += 1) {
      profile.push(pointOf(k, k * phi), pointOf(k, (k + 1) * phi));
      for (let t = 0; t <= 100; t += 1) arcs.push(pointOf(k, k * phi + (phi * t) / 100));
      const [from, to] = [pointOf(k, (k + 1) * phi), pointOf(k + 1, (k + 1) * phi)];
      for (let piece = 1; piece < pieces; piece += 1)
        profile.push([from[0] + ((to[0] - from[0]) * piece) / pieces, from[1] + ((to[1] - from[1]) * piece) / pieces]);
    }
    return { profile, arcs };
  }

  it('keeps every point of the true arc within the chord error of its chord (the estimate is the exact sagitta of a symmetric chord)', () => {
    const { profile, arcs } = hexagon(1);
    const found = nearestFeatureEdge(featureSegments(prism(profile, HEIGHT), 20), [...(arcs[50] as [number, number]), HEIGHT], {
      reach: 5,
      tolerance: 1e-4,
      scale: 20,
    });
    expect(typeof found !== 'string' && 'measure' in found).toBe(true);
    const chain = found as FeatureChain;
    const ratios = arcs.map((p) => chain.measure([p[0], p[1], HEIGHT])?.ratio ?? Infinity);
    expect(Math.max(...ratios)).toBeLessThanOrEqual(1);
  });
});
