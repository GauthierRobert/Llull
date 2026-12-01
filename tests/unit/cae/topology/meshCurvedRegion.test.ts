/** Target regions on CURVED faces and edges of a mesh study (TOP-U, UNSTRUCTURED_SPEC §17): a plate with a through-bore, an annulus meshed in polar cells. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument, type MeshSolidEntity } from '@core/model/types';
import { meshDomainOf, isMeshRefusal, medianEdge, type MeshDomain } from '@cae/topology/meshDomain';
import { meshRegionMasks } from '@cae/topology/meshRegions';
import { meshModel } from './meshSupport';
import { OUTER, THICK, plateWith, type Plate, type PlateOptions, type V } from './annulusPlate';

const SECTORS = 24;
const INNER = 1;
const base = plateWith();

const centroid = (p: Plate, e: number): V => [0, 1, 2].map((k) => p.domain.centroids[3 * e + k] ?? 0) as V;
const radius = (v: V): number => Math.hypot(v[0], v[1]);
const bin = (v: V): number => Math.floor(((Math.atan2(v[1], v[0]) + Math.PI) / (2 * Math.PI)) * SECTORS);
const ids = (mask: Uint8Array): number[] => [...mask].flatMap((flag, e) => (flag === 1 ? [e] : []));
const corners = (p: Plate, e: number): number[] => [0, 1, 2, 3].map((k) => p.domain.elements[4 * e + k] ?? 0);
const nodeAt = (p: Plate, n: number): V => [0, 1, 2].map((k) => p.domain.nodes[3 * n + k] ?? 0) as V;
const all = (p: Plate): number[] => Array.from({ length: p.domain.count }, (_, e) => e);

function ask(p: Plate, target: Record<string, unknown>, depth = 0): Uint8Array | { error: string } {
  const out = meshRegionMasks(p.doc, p.domain, 1, [{ kind: 'target', target: { entityId: p.id, ...target }, depthVoxels: 1 }], depth);
  return 'error' in out ? { error: out.error } : out.mask;
}
const selected = (p: Plate, target: Record<string, unknown>, depth = 0): number[] => {
  const out = ask(p, target, depth);
  if ('error' in out) throw new Error(out.error);
  return ids(out);
};
const refusal = (p: Plate, target: Record<string, unknown>): string => {
  const out = ask(p, target);
  if (!('error' in out)) throw new Error('expected a refusal');
  return out.error;
};
const plateAt = (options: PlateOptions): Plate => plateWith(options);

describe('facesNear on a curved face (a bore)', () => {
  const bore = { facesNear: [[INNER, 0, THICK / 2]] };
  const element = medianEdge(base.domain);

  it('selects exactly the elements with a face on the bore (display 37 chords against 24 mesh sectors)', () => {
    const found = selected(base, bore);
    const onBore = (n: number): boolean => Math.abs(radius(nodeAt(base, n)) - INNER) < 1e-9;
    expect(found).toEqual(all(base).filter((e) => corners(base, e).filter(onBore).length === 3));
    expect(found).toHaveLength(96);
    expect(found.every((e) => Math.abs(radius(centroid(base, e)) - INNER) <= element)).toBe(true);
    expect(found.every((e) => radius(centroid(base, e)) < OUTER - element)).toBe(true);
  });

  it('covers the full circumference and both ends of the bore', () => {
    const found = selected(base, bore);
    expect(new Set(found.map((e) => bin(centroid(base, e)))).size).toBe(SECTORS);
    const zs = found.map((e) => centroid(base, e)[2]);
    expect(Math.min(...zs)).toBeLessThan(THICK / 2);
    expect(Math.max(...zs)).toBeGreaterThan(THICK / 2);
  });

  it('grows by element layers and leaves the rest of the plate out', () => {
    const [d0, d1] = [selected(base, bore, 0), selected(base, bore, 1)];
    expect(d1).toHaveLength(504);
    expect(d0.every((e) => d1.includes(e))).toBe(true);
    expect(d1.every((e) => radius(centroid(base, e)) < INNER + 2 * element)).toBe(true);
  });

  it('selects the outer cylinder as its own face, and the planar cap through the old planar path', () => {
    const outer = selected(base, { facesNear: [[OUTER, 0, THICK / 2]] });
    expect(outer.every((e) => radius(centroid(base, e)) > OUTER - element)).toBe(true);
    expect(new Set(outer.map((e) => bin(centroid(base, e)))).size).toBe(SECTORS);
    const aligned = plateAt({ displaySegments: 48 });
    const cap = selected(aligned, { facesNear: [[2, 0, 0]] });
    expect(cap).toHaveLength(192);
    expect(cap.every((e) => corners(aligned, e).filter((n) => nodeAt(aligned, n)[2] === 0).length >= 3)).toBe(true);
  });

  it('is pure', () => {
    const before = JSON.stringify(base.doc);
    selected(base, bore, 1);
    expect(JSON.stringify(base.doc)).toBe(before);
  });

  it('refuses a point equally near two faces, one too far away, and a sphere, each by name', () => {
    expect(refusal(base, { facesNear: [[INNER, 0, 0]] })).toContain('is equally near two faces');
    expect(refusal(base, { facesNear: [[9, 0, THICK / 2]] })).toContain('(limit ');
    const sphere = execute(createEmptyDocument(), 'add_sphere', { radius: 1, position: [0, 0, 0] });
    const sphereId = sphere.affected[0] ?? '';
    const out = meshRegionMasks(
      sphere.document,
      { ...base.domain, entityOf: base.domain.entityOf.map(() => sphereId) },
      1,
      [{ kind: 'target', target: { entityId: sphereId, facesNear: [[1, 0, 0]] }, depthVoxels: 1 }],
      0,
    );
    expect('error' in out && out.error).toContain('is on a face that is the whole surface of the part');
  });

  it('refuses a display bore the mesh does not follow: too coarse in the band, no mesh face beyond it', () => {
    // mesh bore 0.2 from the display bore: between 0.25 and 0.5 median edges
    expect(refusal(plateAt({ meshInner: 1.2 }), bore)).toContain('the display tessellation is too coarse for this mesh');
    // mesh bore 0.6 from the display bore: beyond twice the bound
    expect(refusal(plateAt({ meshInner: 1.6 }), bore)).toContain('no mesh face of the part lies on the curved face nearest to');
  });

  it('selects the same bore from a display much coarser and much finer than the mesh', () => {
    const truth = selected(base, bore);
    expect(selected(plateAt({ displaySegments: 12 }), bore)).toEqual(truth);
    expect(selected(plateAt({ displaySegments: 96, slices: 3 }), bore)).toEqual(truth);
  });

  it('scales near-linearly with the display size (102k facets against 10k)', () => {
    const [small, big] = [
      plateAt({ displaySegments: 160, slices: 8, sectors: 96, layers: 6 }),
      plateAt({ displaySegments: 500, slices: 50, sectors: 96, layers: 6 }),
    ];
    const run = (p: Plate): number => {
      const start = performance.now();
      expect(selected(p, bore)).toHaveLength(96 * 6 * 2);
      expect(selected(p, { edgesNear: [[INNER, 0, THICK]] })).toHaveLength(96);
      return performance.now() - start;
    };
    const [smallMs, bigMs] = [run(small), run(big)];
    // 10 x the facets: a linear or n log n cost stays well inside 40 x; a quadratic one does not
    expect(bigMs).toBeLessThan(40 * Math.max(smallMs, 20));
  });
});

interface BlockShape {
  readonly width: number;
  readonly height: number;
  readonly radius: number;
  readonly facets: number;
}
const ROUNDED: BlockShape = { width: 10, height: 6, radius: 2, facets: 6 };

/** A block `width` wide, `height` high and `depth` deep whose two top edges are rounded (`facets` per fillet), and a box mesh of it. */
function filletBlock(
  depth: number,
  { width, height, radius, facets }: BlockShape = ROUNDED,
): { readonly ask: (point: V) => Uint8Array | { error: string }; readonly topTruth: () => number[] } {
  const model = meshModel({ cells: [width, 2, height], size: [width, depth, height] });
  const built = meshDomainOf(model.mesh, [model.entityId]);
  if (isMeshRefusal(built)) throw new Error(built.message);
  const domain: MeshDomain = built;
  const [flat0, flat1] = [radius, width - radius];
  const profile: [number, number][] = [
    [0, 0],
    [width, 0],
    [width, height - radius],
  ];
  for (let k = 1; k <= facets; k += 1) {
    const a = ((Math.PI / 2) * k) / facets;
    profile.push([width - radius + radius * Math.cos(a), height - radius + radius * Math.sin(a)]);
  }
  for (let k = 0; k <= facets; k += 1) {
    const a = Math.PI / 2 + ((Math.PI / 2) * k) / facets;
    profile.push([radius + radius * Math.cos(a), height - radius + radius * Math.sin(a)]);
  }
  const triangles: V[][] = profile.flatMap(([ax, az], i) => {
    const [bx, bz] = profile[(i + 1) % profile.length] as [number, number];
    return [
      [
        [ax, 0, az],
        [bx, depth, bz],
        [bx, 0, bz],
      ],
      [
        [ax, 0, az],
        [ax, depth, az],
        [bx, depth, bz],
      ],
      [
        [width / 2, 0, height / 2],
        [ax, 0, az],
        [bx, 0, bz],
      ],
      [
        [width / 2, depth, height / 2],
        [bx, depth, bz],
        [ax, depth, az],
      ],
    ] as V[][];
  });
  const solid: MeshSolidEntity = {
    ...(model.doc.entities[model.entityId] as MeshSolidEntity),
    kind: 'mesh',
    position: [0, 0, 0],
    mesh: { positions: triangles.flat(2), indices: triangles.flatMap((_, n) => [3 * n, 3 * n + 1, 3 * n + 2]) },
  };
  const doc: CadDocument = { ...model.doc, entities: { ...model.doc.entities, [model.entityId]: solid } };
  const ask = (point: V): Uint8Array | { error: string } => {
    const out = meshRegionMasks(
      doc,
      domain,
      1,
      [{ kind: 'target', target: { entityId: model.entityId, facesNear: [point] }, depthVoxels: 1 }],
      0,
    );
    return 'error' in out ? { error: out.error } : out.mask;
  };
  /** Independent truth: elements with three corners on the top plane z = 6 inside the flat width 2 <= x <= 8. */
  const topTruth = (): number[] =>
    Array.from({ length: domain.count }, (_, e) => e).filter(
      (e) =>
        [0, 1, 2, 3]
          .map((k) => domain.elements[4 * e + k] ?? 0)
          .filter((n) => domain.nodes[3 * n + 2] === height && (domain.nodes[3 * n] ?? -1) >= flat0 && (domain.nodes[3 * n] ?? 99) <= flat1)
          .length === 3,
    );
  return { ask, topTruth };
}

describe('a flat face beside a fillet', () => {
  for (const depth of [2, 4, 10]) {
    it(`takes exactly the flat top of a block ${depth} deep, not the fillets or the sides`, () => {
      const block = filletBlock(depth);
      const out = block.ask([5, depth / 2, 6]);
      if ('error' in out) throw new Error(out.error);
      expect(ids(out)).toEqual(block.topTruth());
      expect(ids(out).length).toBeGreaterThan(0);
    });
  }

  it('refuses a small flat face between fillets that are not smaller than it, by name, however the display is dense', () => {
    for (const shape of [
      { width: 10, height: 6, radius: 4.5, facets: 6 },
      { width: 10, height: 20, radius: 4.5, facets: 6 },
      { width: 10, height: 6, radius: 4.75, facets: 6 },
    ]) {
      const out = filletBlock(4, shape).ask([5, 2, shape.height]);
      expect('error' in out && out.error).toContain('flat face tangent to curved faces that are not smaller than it');
    }
  });

  it('still takes a flat face that is clearly larger than its fillet facets', () => {
    const shape = { width: 12, height: 6, radius: 4.5, facets: 24 };
    const block = filletBlock(4, shape);
    const out = block.ask([6, 2, 6]);
    if ('error' in out) throw new Error(out.error);
    expect(ids(out)).toEqual(block.topTruth());
  });

  it('refuses a point on a fillet, which runs tangentially into the flat top, by name', () => {
    const out = filletBlock(4).ask([8 + 2 * Math.cos(Math.PI / 4), 2, 4 + 2 * Math.sin(Math.PI / 4)]);
    expect('error' in out && out.error).toContain('runs tangentially into a flat face');
  });
});

describe('edgesNear on a curved edge (the rim of a bore)', () => {
  const rim = { edgesNear: [[INNER, 0, THICK]] };
  const element = medianEdge(base.domain);
  const onRim =
    (p: Plate, radiusOfRim: number, z: number) =>
    (n: number): boolean =>
      Math.abs(radius(nodeAt(p, n)) - radiusOfRim) < 1e-9 && Math.abs(nodeAt(p, n)[2] - z) < 1e-9;

  it('selects exactly the ring of elements with a mesh edge on the top rim, at the right z', () => {
    const found = selected(base, rim);
    expect(found).toEqual(all(base).filter((e) => corners(base, e).filter(onRim(base, INNER, THICK)).length >= 2));
    expect(found).toHaveLength(24);
    expect(new Set(found.map((e) => bin(centroid(base, e)))).size).toBe(SECTORS);
    expect(found.every((e) => centroid(base, e)[2] > THICK - element && radius(centroid(base, e)) < INNER + element)).toBe(true);
  });

  it('takes the bottom and the outer rim separately, and grows by layers', () => {
    expect(selected(base, { edgesNear: [[INNER, 0, 0]] }).every((e) => centroid(base, e)[2] < element)).toBe(true);
    expect(selected(base, { edgesNear: [[OUTER, 0, THICK]] }).every((e) => radius(centroid(base, e)) > OUTER - element)).toBe(true);
    expect(selected(base, rim, 1).length).toBeGreaterThan(24);
  });

  it('takes the full ring of a display coarser and a display finer than the mesh', () => {
    const truth = selected(base, rim);
    expect(selected(plateAt({ displaySegments: 12 }), rim)).toEqual(truth);
    expect(selected(plateAt({ displaySegments: 96 }), rim)).toEqual(truth);
  });

  it('takes only the rim elements on a graded mesh whose first layer is well off the rim, not several layers', () => {
    for (const first of [0.02, 0.01]) {
      const graded = plateAt({ grading: [0, first, 0.03, 0.1, 0.4, 1], sectors: 48 });
      const found = selected(graded, rim);
      expect(found).toEqual(all(graded).filter((e) => corners(graded, e).filter(onRim(graded, INNER, THICK)).length >= 2));
      expect(found).toHaveLength(48);
    }
  });

  it('refuses by name a mesh layer closer to the rim than the display tessellation resolves', () => {
    for (const first of [0.004, 0.002]) {
      const graded = plateAt({ grading: [0, first, 0.03, 0.1, 0.4, 1], sectors: 48 });
      expect(refusal(graded, rim)).toContain('mesh nodes lie within two chord errors of the curved edge but not along it');
    }
  });

  it('refuses a point equally near two edges, one too far away, a display chain the mesh does not follow, and a mesh with no edge on it', () => {
    expect(refusal(base, { edgesNear: [[INNER, 0, THICK / 2]] })).toContain('is equally near two feature edges');
    expect(refusal(base, { edgesNear: [[9, 0, THICK / 2]] })).toContain('(limit ');
    // mesh bore 0.006 off the 48-chord display bore: between one and two chord errors
    expect(refusal(plateAt({ displaySegments: 48, meshInner: 1.006 }), rim)).toContain(
      'the display tessellation is too coarse for this mesh',
    );
    expect(refusal(plateAt({ meshInner: 1.6 }), rim)).toContain('no mesh edge of the part lies on the feature edge nearest to');
  });
});
