/** Target regions on CURVED faces and edges of a mesh study (TOP-U, UNSTRUCTURED_SPEC §17): a plate with a through-bore, an annulus meshed in polar cells. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument, type MeshSolidEntity } from '@core/model/types';
import type { FeMeshArtifact } from '@core/model/analysis';
import { meshDomainOf, isMeshRefusal, medianEdge, type MeshDomain } from '@cae/topology/meshDomain';
import { meshRegionMasks } from '@cae/topology/meshRegions';

const [INNER, OUTER, THICK] = [1, 3, 1];
const [RINGS, SECTORS, LAYERS] = [4, 24, 2];
const DISPLAY_SEGMENTS = 48;

/** Tetrahedra of the unit cube along its diagonal (Kuhn), one per axis order. */
const KUHN: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];

function annulusMesh(entityId: string): FeMeshArtifact {
  const at = (i: number, j: number, k: number): number => 1 + i + (RINGS + 1) * ((j % SECTORS) + SECTORS * k);
  const nodes: [number, number, number, number][] = [];
  for (let k = 0; k <= LAYERS; k += 1)
    for (let j = 0; j < SECTORS; j += 1)
      for (let i = 0; i <= RINGS; i += 1) {
        const r = INNER + ((OUTER - INNER) * i) / RINGS;
        const a = (2 * Math.PI * j) / SECTORS;
        nodes.push([at(i, j, k), r * Math.cos(a), r * Math.sin(a), (THICK * k) / LAYERS]);
      }
  const elements: number[][] = [];
  for (let k = 0; k < LAYERS; k += 1)
    for (let j = 0; j < SECTORS; j += 1)
      for (let i = 0; i < RINGS; i += 1)
        for (const order of KUHN) {
          const cursor = [i, j, k];
          const path = [at(i, j, k)];
          for (const axis of order) {
            cursor[axis] = (cursor[axis] ?? 0) + 1;
            path.push(at(cursor[0] ?? 0, cursor[1] ?? 0, cursor[2] ?? 0));
          }
          elements.push([elements.length + 1, ...path]);
        }
  return {
    kind: 'fe_mesh',
    unitSystem: 'N-mm-t-s',
    mesher: 'test-annulus',
    mesherVersion: '1',
    inputHash: 'x',
    nodes,
    blocks: [{ type: 'C3D4', entityId, elements }],
    nodeSets: {},
    faceSets: {},
    targets: {},
  };
}

type V = [number, number, number];
/** Display solid of the same plate: bore and rim tessellated with `DISPLAY_SEGMENTS` chords (finer than the mesh). */
function plateTriangles(): V[][] {
  const ring = (r: number, z: number, j: number): V => [
    r * Math.cos((2 * Math.PI * j) / DISPLAY_SEGMENTS),
    r * Math.sin((2 * Math.PI * j) / DISPLAY_SEGMENTS),
    z,
  ];
  const out: V[][] = [];
  for (let j = 0; j < DISPLAY_SEGMENTS; j += 1) {
    for (const [r, flip] of [
      [INNER, true],
      [OUTER, false],
    ] as const) {
      const [a, b, c, d] = [ring(r, 0, j), ring(r, 0, j + 1), ring(r, THICK, j + 1), ring(r, THICK, j)];
      out.push(flip ? [a, c, b] : [a, b, c], flip ? [a, d, c] : [a, c, d]);
    }
    for (const z of [0, THICK]) {
      const [a, b, c, d] = [ring(INNER, z, j), ring(INNER, z, j + 1), ring(OUTER, z, j + 1), ring(OUTER, z, j)];
      out.push(z === 0 ? [a, c, b] : [a, b, c], z === 0 ? [a, d, c] : [a, c, d]);
    }
  }
  return out;
}

function plate(): { doc: CadDocument; id: string; domain: MeshDomain } {
  const added = execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1] });
  const id = added.affected[0] ?? '';
  const box = added.document.entities[id];
  if (box === undefined) throw new Error('no box');
  const triangles = plateTriangles();
  const solid: MeshSolidEntity = {
    ...box,
    kind: 'mesh',
    position: [0, 0, 0],
    mesh: { positions: triangles.flat(2), indices: triangles.flatMap((_, n) => [3 * n, 3 * n + 1, 3 * n + 2]) },
  };
  const built = meshDomainOf(annulusMesh(id), [id]);
  if (isMeshRefusal(built)) throw new Error(built.message);
  return { doc: { ...added.document, entities: { ...added.document.entities, [id]: solid } }, id, domain: built };
}

const { doc, id, domain } = plate();
const element = medianEdge(domain);
const centroid = (e: number): V => [0, 1, 2].map((k) => domain.centroids[3 * e + k] ?? 0) as V;
const radius = (p: V): number => Math.hypot(p[0], p[1]);
const ids = (mask: Uint8Array): number[] => [...mask].flatMap((flag, e) => (flag === 1 ? [e] : []));
const corners = (e: number): number[] => [0, 1, 2, 3].map((k) => domain.elements[4 * e + k] ?? 0);
const nodeAt = (n: number): V => [0, 1, 2].map((k) => domain.nodes[3 * n + k] ?? 0) as V;

function ask(target: Record<string, unknown>, depth = 0, subject: CadDocument = doc): Uint8Array | { error: string } {
  const out = meshRegionMasks(subject, domain, 1, [{ kind: 'target', target: { entityId: id, ...target }, depthVoxels: 1 }], depth);
  return 'error' in out ? { error: out.error } : out.mask;
}
const selected = (target: Record<string, unknown>, depth = 0): number[] => {
  const out = ask(target, depth);
  if ('error' in out) throw new Error(out.error);
  return ids(out);
};

describe('facesNear on a curved face (a bore)', () => {
  const bore = { facesNear: [[INNER, 0, THICK / 2]] };

  it('selects the ring of elements at the bore and nothing near the outer face or the caps beyond them', () => {
    const found = selected(bore);
    expect(found.length).toBeGreaterThan(0);
    // independent truth: an element has a face on the bore iff three corners lie on r = INNER
    const truth = Array.from({ length: domain.count }, (_, e) => e).filter(
      (e) => corners(e).filter((n) => Math.abs(radius(nodeAt(n)) - INNER) < 1e-9).length === 3,
    );
    expect(found).toEqual(truth);
    expect(found.every((e) => Math.abs(radius(centroid(e)) - INNER) <= element)).toBe(true);
    expect(found.every((e) => radius(centroid(e)) < OUTER - element)).toBe(true);
  });

  it('covers the full circumference and both caps edges of the bore', () => {
    const bins = new Set(
      selected(bore).map((e) => Math.floor(((Math.atan2(centroid(e)[1], centroid(e)[0]) + Math.PI) / (2 * Math.PI)) * SECTORS)),
    );
    expect(bins.size).toBe(SECTORS);
    const zs = selected(bore).map((e) => centroid(e)[2]);
    expect(Math.min(...zs)).toBeLessThan(THICK / LAYERS);
    expect(Math.max(...zs)).toBeGreaterThan(THICK - THICK / LAYERS);
  });

  it('grows by element layers and leaves the rest of the plate out at depth 0', () => {
    const [d0, d1] = [selected(bore, 0), selected(bore, 1)];
    expect(d1.length).toBeGreaterThan(d0.length);
    expect(d0.every((e) => d1.includes(e))).toBe(true);
    expect(d1.every((e) => radius(centroid(e)) < INNER + 2 * element)).toBe(true);
  });

  it('selects the outer cylinder as its own face', () => {
    const outer = selected({ facesNear: [[OUTER, 0, THICK / 2]] });
    expect(outer.every((e) => radius(centroid(e)) > OUTER - element)).toBe(true);
    expect(
      new Set(outer.map((e) => Math.floor(((Math.atan2(centroid(e)[1], centroid(e)[0]) + Math.PI) / (2 * Math.PI)) * SECTORS))).size,
    ).toBe(SECTORS);
  });

  it('refuses a point equally near two faces, one too far away and a face that is the whole surface, by name', () => {
    expect((ask({ facesNear: [[INNER, 0, 0]] }) as { error: string }).error).toContain('equally near two faces');
    expect((ask({ facesNear: [[9, 0, THICK / 2]] }) as { error: string }).error).toContain('limit');
    const sphere = execute(createEmptyDocument(), 'add_sphere', { radius: 1, position: [0, 0, 0] });
    const sphereId = sphere.affected[0] ?? '';
    const out = meshRegionMasks(
      sphere.document,
      { ...domain, entityOf: domain.entityOf.map(() => sphereId) },
      1,
      [{ kind: 'target', target: { entityId: sphereId, facesNear: [[1, 0, 0]] }, depthVoxels: 1 }],
      0,
    );
    expect('error' in out && out.error).toContain('whole surface');
  });

  it('still takes the planar cap of the same plate and is pure', () => {
    const cap = selected({ facesNear: [[2, 0, 0]] });
    expect(cap.length).toBeGreaterThan(0);
    expect(cap.every((e) => corners(e).filter((n) => nodeAt(n)[2] === 0).length >= 3)).toBe(true);
    const before = JSON.stringify(doc);
    ask(bore, 1);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('refuses a coarse display tessellation by name and selects nothing when no mesh face is on the face', () => {
    const far: MeshDomain = { ...domain, nodes: domain.nodes.map((v, n) => (n % 3 === 2 ? v : v * 1.2)) };
    const out = meshRegionMasks(
      doc,
      far,
      1,
      [{ kind: 'target', target: { entityId: id, facesNear: [[INNER, 0, THICK / 2]] }, depthVoxels: 1 }],
      0,
    );
    expect('error' in out && out.error).toMatch(/too coarse|no mesh face/);
  });
});

describe('edgesNear on a curved edge (the rim of a bore)', () => {
  const rim = { edgesNear: [[INNER, 0, THICK]] };

  it('selects the full ring of elements with a mesh edge on the top rim, at the right z', () => {
    const found = selected(rim);
    const onRim = (n: number): boolean => Math.abs(radius(nodeAt(n)) - INNER) < 1e-9 && Math.abs(nodeAt(n)[2] - THICK) < 1e-9;
    const truth = Array.from({ length: domain.count }, (_, e) => e).filter((e) => corners(e).filter(onRim).length >= 2);
    expect(found).toEqual(truth);
    const bins = new Set(found.map((e) => Math.floor(((Math.atan2(centroid(e)[1], centroid(e)[0]) + Math.PI) / (2 * Math.PI)) * SECTORS)));
    expect(bins.size).toBe(SECTORS);
    expect(found.every((e) => centroid(e)[2] > THICK - element && radius(centroid(e)) < INNER + element)).toBe(true);
  });

  it('takes the bottom rim and the outer rim separately, and grows by layers', () => {
    const bottom = selected({ edgesNear: [[INNER, 0, 0]] });
    expect(bottom.every((e) => centroid(e)[2] < element)).toBe(true);
    const outer = selected({ edgesNear: [[OUTER, 0, THICK]] });
    expect(outer.every((e) => radius(centroid(e)) > OUTER - element)).toBe(true);
    expect(selected(rim, 1).length).toBeGreaterThan(selected(rim, 0).length);
  });

  it('refuses a point equally near two edges and one too far away, by name', () => {
    expect((ask({ edgesNear: [[INNER, 0, THICK / 2]] }) as { error: string }).error).toContain('equally near two feature edges');
    expect((ask({ edgesNear: [[9, 0, THICK / 2]] }) as { error: string }).error).toContain('limit');
  });
});
