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
    const cap = selected(plateAt({ displaySegments: 48 }), { facesNear: [[2, 0, 0]] });
    expect(cap).toHaveLength(192);
    expect(cap.every((e) => corners(base, e).filter((n) => nodeAt(base, n)[2] === 0).length >= 3)).toBe(true);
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

  it('selects a large display in a bounded time (100k facets)', () => {
    const big = plateAt({ displaySegments: 500, slices: 50, sectors: 96, layers: 6 });
    const start = performance.now();
    const found = selected(big, bore);
    const faceMs = performance.now() - start;
    const rim = selected(big, { edgesNear: [[INNER, 0, THICK]] });
    expect(found).toHaveLength(96 * 6 * 2);
    expect(rim).toHaveLength(96);
    expect(performance.now() - start).toBeLessThan(20_000);
    expect(faceMs).toBeLessThan(15_000);
  });
});

describe('a flat face beside a fillet', () => {
  const model = meshModel({ cells: [10, 2, 6], size: [10, 2, 6] });
  const domain: MeshDomain = (() => {
    const built = meshDomainOf(model.mesh, [model.entityId]);
    if (isMeshRefusal(built)) throw new Error(built.message);
    return built;
  })();
  /** Profile of a block 10 x 6 whose two top edges are rounded with radius 2 (6 facets each), CCW in x-z. */
  const profile: [number, number][] = [
    [0, 0],
    [10, 0],
    [10, 4],
  ];
  for (let k = 1; k <= 6; k += 1) profile.push([8 + 2 * Math.cos((15 * k * Math.PI) / 180), 4 + 2 * Math.sin((15 * k * Math.PI) / 180)]);
  for (let k = 0; k <= 6; k += 1)
    profile.push([2 + 2 * Math.cos(((90 + 15 * k) * Math.PI) / 180), 4 + 2 * Math.sin(((90 + 15 * k) * Math.PI) / 180)]);
  const triangles: V[][] = profile.flatMap(([ax, az], i) => {
    const [bx, bz] = profile[(i + 1) % profile.length] as [number, number];
    const [cx, cz] = [5, 3];
    return [
      [
        [ax, 0, az],
        [bx, 2, bz],
        [bx, 0, bz],
      ],
      [
        [ax, 0, az],
        [ax, 2, az],
        [bx, 2, bz],
      ],
      [
        [cx, 0, cz],
        [ax, 0, az],
        [bx, 0, bz],
      ],
      [
        [cx, 2, cz],
        [bx, 2, bz],
        [ax, 2, az],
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

  it('takes the flat top only, not the fillets or the sides', () => {
    const out = ask([5, 1, 6]);
    if ('error' in out) throw new Error(out.error);
    const found = ids(out);
    expect(found.length).toBeGreaterThan(0);
    const z = (n: number): number => domain.nodes[3 * n + 2] ?? 0;
    const x = (n: number): number => domain.nodes[3 * n] ?? 0;
    const cornersOf = (e: number): number[] => [0, 1, 2, 3].map((k) => domain.elements[4 * e + k] ?? 0);
    expect(found.every((e) => cornersOf(e).filter((n) => z(n) === 6 && x(n) >= 2 && x(n) <= 8).length === 3)).toBe(true);
  });

  it('refuses a point on a fillet, which runs tangentially into the flat top, by name', () => {
    const out = ask([8 + 2 * Math.cos(Math.PI / 4), 1, 4 + 2 * Math.sin(Math.PI / 4)]);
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

  it('takes only the rim elements on a graded mesh whose median edge is large, not several layers', () => {
    const graded = plateAt({ grading: [0, 0.01, 0.03, 0.1, 0.4, 1], sectors: 48 });
    const found = selected(graded, rim);
    expect(found).toEqual(all(graded).filter((e) => corners(graded, e).filter(onRim(graded, INNER, THICK)).length >= 2));
    expect(found).toHaveLength(48);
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
