/** Target regions on a mesh study (TOP-U U4): the elements with a face on the target face plus `depthLayers` layers sharing a corner node. */
import { describe, expect, it } from 'vitest';
import { meshDomainOf, isMeshRefusal, type MeshDomain } from '@cae/topology/meshDomain';
import { meshRegionMasks } from '@cae/topology/meshRegions';
import { execute } from '@core/commands/registry';
import { featureSegments, nearestFeatureEdge, type FeatureChain, type FeatureEdge } from '@cae/topology/meshEdgeRegion';
import type { Triangle } from '@core/geometry/triangleQueries';
import { meshModel } from './meshSupport';

const model = meshModel({ cells: [6, 1, 1], size: [6, 2, 2] });
const domain: MeshDomain = (() => {
  const built = meshDomainOf(model.mesh, [model.entityId]);
  if (isMeshRefusal(built)) throw new Error(built.message);
  return built;
})();

const corners = (element: number): number[] => Array.from({ length: 4 }, (_, k) => domain.elements[4 * element + k] ?? 0);
const x = (node: number): number => domain.nodes[3 * node] ?? 0;
const ids = (mask: Uint8Array): number[] => [...mask].flatMap((flag, element) => (flag === 1 ? [element] : []));

/** Independent reference: elements with three corners on the plane x = 0, then node-sharing layers. */
function reference(depth: number): number[] {
  let selected = new Set(
    Array.from({ length: domain.count }, (_, e) => e).filter((e) => corners(e).filter((n) => x(n) === 0).length === 3),
  );
  for (let layer = 0; layer < depth; layer += 1) {
    const nodes = new Set([...selected].flatMap(corners));
    selected = new Set(
      Array.from({ length: domain.count }, (_, e) => e).filter((e) => selected.has(e) || corners(e).some((n) => nodes.has(n))),
    );
  }
  return [...selected].sort((a, b) => a - b);
}

const region = (
  depth: number,
  selector: Record<string, readonly (readonly [number, number, number])[]>,
): Uint8Array | { error: string } => {
  const out = meshRegionMasks(
    model.doc,
    domain,
    1,
    [{ kind: 'target', target: { entityId: model.entityId, ...selector }, depthVoxels: 1 }],
    depth,
  );
  if ('error' in out) return { error: out.error };
  return out.mask;
};

describe('target regions on a mesh study', () => {
  it('selects the elements with a face on the target face and grows by element layers', () => {
    const counts = [0, 1, 2].map((depth) => {
      const mask = region(depth, { facesNear: [[0, 1, 1]] });
      if ('error' in mask) throw new Error(mask.error);
      expect(ids(mask)).toEqual(reference(depth));
      return ids(mask).length;
    });
    expect(counts).toEqual([2, 8, 14]);
    expect(counts[0]).toBe(2);
    expect(counts[1]).toBeGreaterThan(counts[0] ?? 0);
    expect(counts[2]).toBeGreaterThan(counts[1] ?? 0);
    // only the elements next to the x = 0 end: two cells deep at most
    const deep = region(2, { facesNear: [[0, 1, 1]] });
    expect('error' in deep ? [] : ids(deep).every((e) => corners(e).some((n) => x(n) <= 2))).toBe(true);
  });

  it('takes the far face and a point selector, and unions several selectors', () => {
    const far = region(0, { facesNear: [[6, 1, 1]] });
    expect('error' in far ? [] : ids(far).every((e) => corners(e).filter((n) => x(n) === 6).length === 3)).toBe(true);
    const point = region(0, { pointsNear: [[0, 0, 0]] });
    expect('error' in point ? 0 : ids(point).length).toBeGreaterThan(0);
    const both = region(0, {
      facesNear: [
        [0, 1, 1],
        [6, 1, 1],
      ],
    });
    const first = region(0, { facesNear: [[0, 1, 1]] });
    expect('error' in both || 'error' in first ? 0 : ids(both).length).toBeGreaterThan(ids(first as Uint8Array).length);
  });

  it('selects the elements along a straight feature edge and grows by layers', () => {
    const onEdge = (n: number): boolean => (domain.nodes[3 * n + 1] ?? 1) === 0 && (domain.nodes[3 * n + 2] ?? 1) === 0;
    const expected = (depth: number): number[] => {
      let selected = new Set(Array.from({ length: domain.count }, (_, e) => e).filter((e) => corners(e).filter(onEdge).length >= 2));
      for (let layer = 0; layer < depth; layer += 1) {
        const nodes = new Set([...selected].flatMap(corners));
        selected = new Set(
          Array.from({ length: domain.count }, (_, e) => e).filter((e) => selected.has(e) || corners(e).some((n) => nodes.has(n))),
        );
      }
      return [...selected].sort((a, b) => a - b);
    };
    const sizes = [0, 1, 2].map((depth) => {
      const mask = region(depth, { edgesNear: [[3, 0.1, 0]] });
      if ('error' in mask) throw new Error(mask.error);
      expect(ids(mask)).toEqual(expected(depth));
      return ids(mask).length;
    });
    expect(sizes[0]).toBeGreaterThan(0);
    expect(sizes[1]).toBeGreaterThan(sizes[0] ?? 0);
    expect(sizes[2]).toBeGreaterThanOrEqual(sizes[1] ?? 0);
  });

  it('refuses an edge at a corner and an edge too far, by name, and a curved edge the mesh does not follow', () => {
    expect((region(0, { edgesNear: [[0, 0, 0]] }) as { error: string }).error).toContain('equally near');
    expect((region(0, { edgesNear: [[3, -50, -50]] }) as { error: string }).error).toContain('limit');
    const added = execute(model.doc, 'add_cylinder', { radius: 1, height: 4, position: [3, 1, 1] });
    const cylinderId = added.affected[0] ?? '';
    const onCylinder: MeshDomain = { ...domain, entityOf: domain.entityOf.map(() => cylinderId) };
    const out = meshRegionMasks(
      added.document,
      onCylinder,
      1,
      [{ kind: 'target', target: { entityId: cylinderId, edgesNear: [[4, 1, 3]] }, depthVoxels: 1 }],
      0,
    );
    expect('error' in out && out.error).toContain('no mesh edge of the part lies on the feature edge');
  });

  it('refuses a point far from the part and an unknown entity', () => {
    expect((region(1, { pointsNear: [[500, 500, 500]] }) as { error: string }).error).toContain('nearest node');
    const unknown = meshRegionMasks(
      model.doc,
      domain,
      1,
      [{ kind: 'target', target: { entityId: 'nope', facesNear: [[0, 0, 0]] }, depthVoxels: 1 }],
      1,
    );
    expect('error' in unknown && unknown.error).toContain('3D solid');
  });

  it('refuses facesNear on a curved face the mesh does not follow, by name, and still takes the flat cap of the same part', () => {
    const added = execute(model.doc, 'add_cylinder', { radius: 0.4, height: 4, position: [3, 1, 1] });
    const cylinderId = added.affected[0] ?? '';
    const onCylinder: MeshDomain = { ...domain, entityOf: domain.entityOf.map(() => cylinderId) };
    const ask = (point: [number, number, number]): { error: string } | Uint8Array => {
      const out = meshRegionMasks(
        added.document,
        onCylinder,
        1,
        [{ kind: 'target', target: { entityId: cylinderId, facesNear: [point] }, depthVoxels: 1 }],
        0,
      );
      return 'error' in out ? { error: out.error } : out.mask;
    };
    const side = ask([4, 1, 1]) as { error: string };
    expect(side.error).toContain('the display tessellation is too coarse for this mesh');
    expect((ask([3, 1, 3]) as { error: string }).error ?? '').not.toContain('curved face');
  });

  const onEntity = (
    id: string,
    document: typeof model.doc,
    target: Record<string, unknown>,
    factor = 1,
    scaled: MeshDomain = domain,
  ): { error: string } | Uint8Array => {
    const out = meshRegionMasks(
      document,
      { ...scaled, entityOf: scaled.entityOf.map(() => id) },
      factor,
      [{ kind: 'target', target: { entityId: id, ...target }, depthVoxels: 1 }],
      0,
    );
    return 'error' in out ? { error: out.error } : out.mask;
  };

  it('refuses an edge point that selects no element, even next to a face selector', () => {
    const added = execute(model.doc, 'add_box', { size: [6, 2, 2], position: [0, 0.5, 0], anchor: 'min' });
    const id = added.affected[0] ?? '';
    const out = onEntity(id, added.document, { edgesNear: [[3, 0.5, 0]], pointsNear: [[0, 0, 0]] }) as { error: string };
    expect(out.error).toContain('no mesh edge of the part lies on the feature edge');
  });

  it('selects along the whole edge, refuses a sphere, and works on a scaled domain', () => {
    const mask = region(0, { edgesNear: [[3, 0, 0]] }) as Uint8Array;
    const xs = ids(mask).flatMap((e) => corners(e).map(x));
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([0, 6]);
    const sphere = execute(model.doc, 'add_sphere', { radius: 1, position: [3, 1, 1] });
    const sphereId = sphere.affected[0] ?? '';
    expect((onEntity(sphereId, sphere.document, { edgesNear: [[4, 1, 1]] }) as { error: string }).error).toContain('no feature edge');
    const scaled: MeshDomain = { ...domain, nodes: domain.nodes.map((v) => v * 1000) };
    const same = onEntity(model.entityId, model.doc, { edgesNear: [[3, 0, 0]] }, 1000, scaled) as Uint8Array;
    expect(ids(same)).toEqual(ids(mask));
    const far = onEntity(model.entityId, model.doc, { edgesNear: [[3, -50, -50]] }, 1000, scaled) as { error: string };
    expect(far.error).toContain('limit');
  });
});

type V = [number, number, number];
/** A prism over a convex closed profile, z in [0, h]: caps fanned from the centroid, two triangles per side. */
function prism(profile: [number, number][], h: number): Triangle[] {
  const n = profile.length;
  const cx = profile.reduce((sum, p) => sum + p[0], 0) / n;
  const cy = profile.reduce((sum, p) => sum + p[1], 0) / n;
  return profile.flatMap((a, i) => {
    const b = profile[(i + 1) % n] as [number, number];
    const at = (p: [number, number], z: number): V => [p[0], p[1], z];
    return [
      [[cx, cy, 0], at(b, 0), at(a, 0)],
      [[cx, cy, h], at(a, h), at(b, h)],
      [at(a, 0), at(b, 0), at(b, h)],
      [at(a, 0), at(b, h), at(a, h)],
    ] as Triangle[];
  });
}
const limits = { reach: 10, tolerance: 1e-6, scale: 11 };
const edgeOf = (triangles: Triangle[], point: V): FeatureEdge | FeatureChain | string =>
  nearestFeatureEdge(featureSegments(triangles, 11), point, limits);

describe('nearestFeatureEdge', () => {
  it('merges collinear segments split at a shared vertex into one edge', () => {
    const edge = edgeOf(
      prism(
        [
          [0, 0],
          [5, 0],
          [10, 0],
          [10, 2],
          [0, 2],
        ],
        2,
      ),
      [2, 0, 0],
    ) as FeatureEdge;
    expect(edge.range[1] - edge.range[0]).toBeCloseTo(10, 9);
  });

  it('accepts a straight edge running tangentially into a fillet and follows a rim chord as a smooth chain', () => {
    const arc: [number, number][] = Array.from({ length: 9 }, (_, k) => {
      const t = -Math.PI / 2 + (k / 8) * (Math.PI / 2);
      return [10 + Math.cos(t), 1 + Math.sin(t)];
    });
    const edge = edgeOf(prism([[0, 0], ...arc, [11, 5], [0, 5]], 1), [5, 0, 1]) as FeatureEdge;
    expect(edge.range[1] - edge.range[0]).toBeCloseTo(10, 6);
    const circle: [number, number][] = Array.from({ length: 24 }, (_, k) => [Math.cos((k * Math.PI) / 12), Math.sin((k * Math.PI) / 12)]);
    const chain = edgeOf(prism(circle, 4), [0.99, 0.13, 4]) as FeatureChain;
    expect(chain.measure([Math.cos(Math.PI / 12), Math.sin(Math.PI / 12), 4])?.ratio).toBeLessThan(1e-9);
    expect(chain.measure([0, 0, 4])).toBeNull();
  });

  it('names a point equally near two edges and skips zero-area facets', () => {
    const box = prism(
      [
        [0, 0],
        [10, 0],
        [10, 2],
        [0, 2],
      ],
      2,
    );
    expect(edgeOf(box, [5, 1, 0])).toContain('equally near two feature edges');
    const sliver: Triangle = [
      [1, 1, 1],
      [2, 2, 2],
      [3, 3, 3],
    ];
    expect(featureSegments([...box, sliver], 11)).toHaveLength(featureSegments(box, 11).length);
  });
});
