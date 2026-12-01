/** Fixture of the curved-region tests: a plate with a through-bore (an annulus), meshed in polar tetrahedra and displayed as a coarser or finer tessellation. */
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument, type MeshSolidEntity } from '@core/model/types';
import type { FeMeshArtifact } from '@core/model/analysis';
import { meshDomainOf, isMeshRefusal, type MeshDomain } from '@cae/topology/meshDomain';

export const OUTER = 3;
export const THICK = 1;
export type V = [number, number, number];

export interface PlateOptions {
  /** Bore radius of the display solid (default 1). */
  readonly displayInner?: number;
  /** Bore radius of the mesh (default: the display radius). */
  readonly meshInner?: number;
  /** Chords of the display tessellation (default 37: not a multiple of the mesh sectors). */
  readonly displaySegments?: number;
  /** Display facet rows along the thickness (default 1). */
  readonly slices?: number;
  readonly sectors?: number;
  readonly layers?: number;
  /** Radii of the mesh rings from the bore outwards, as fractions of the wall (default 5 equal rings). */
  readonly grading?: readonly number[];
}

/** Tetrahedra of the unit cube along its diagonal (Kuhn), one per axis order. */
const KUHN: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];

function annulusMesh(entityId: string, inner: number, sectors: number, layers: number, grading: readonly number[]): FeMeshArtifact {
  const rings = grading.length - 1;
  const at = (i: number, j: number, k: number): number => 1 + i + (rings + 1) * ((j % sectors) + sectors * k);
  const nodes: [number, number, number, number][] = [];
  for (let k = 0; k <= layers; k += 1)
    for (let j = 0; j < sectors; j += 1)
      for (let i = 0; i <= rings; i += 1) {
        const r = inner + (OUTER - inner) * (grading[i] ?? 0);
        const a = (2 * Math.PI * j) / sectors;
        nodes.push([at(i, j, k), r * Math.cos(a), r * Math.sin(a), (THICK * k) / layers]);
      }
  const elements: number[][] = [];
  for (let k = 0; k < layers; k += 1)
    for (let j = 0; j < sectors; j += 1)
      for (let i = 0; i < rings; i += 1)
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

/** Outward-oriented display facets: bore and rim as `segments` chords (`slices` rows), annular caps. */
function plateTriangles(inner: number, segments: number, slices: number): V[][] {
  const ring = (r: number, z: number, j: number): V => [
    r * Math.cos((2 * Math.PI * j) / segments),
    r * Math.sin((2 * Math.PI * j) / segments),
    z,
  ];
  const out: V[][] = [];
  for (let j = 0; j < segments; j += 1) {
    for (let s = 0; s < slices; s += 1) {
      const [z0, z1] = [(THICK * s) / slices, (THICK * (s + 1)) / slices];
      for (const [r, flip] of [
        [inner, true],
        [OUTER, false],
      ] as const) {
        const [a, b, c, d] = [ring(r, z0, j), ring(r, z0, j + 1), ring(r, z1, j + 1), ring(r, z1, j)];
        out.push(flip ? [a, c, b] : [a, b, c], flip ? [a, d, c] : [a, c, d]);
      }
    }
    for (const z of [0, THICK]) {
      const [a, b, c, d] = [ring(inner, z, j), ring(inner, z, j + 1), ring(OUTER, z, j + 1), ring(OUTER, z, j)];
      out.push(z === 0 ? [a, c, b] : [a, b, c], z === 0 ? [a, d, c] : [a, c, d]);
    }
  }
  return out;
}

export interface Plate {
  readonly doc: CadDocument;
  readonly id: string;
  readonly domain: MeshDomain;
}

/** A document whose one solid is the displayed plate, and the mesh domain of the polar mesh of it. */
export function plateWith(options: PlateOptions = {}): Plate {
  const displayInner = options.displayInner ?? 1;
  const added = execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1] });
  const id = added.affected[0] ?? '';
  const box = added.document.entities[id];
  if (box === undefined) throw new Error('no box');
  const triangles = plateTriangles(displayInner, options.displaySegments ?? 37, options.slices ?? 1);
  const solid: MeshSolidEntity = {
    ...box,
    kind: 'mesh',
    position: [0, 0, 0],
    mesh: { positions: triangles.flat(2), indices: triangles.flatMap((_, n) => [3 * n, 3 * n + 1, 3 * n + 2]) },
  };
  const grading = options.grading ?? [0, 0.25, 0.5, 0.75, 1];
  const built = meshDomainOf(annulusMesh(id, options.meshInner ?? displayInner, options.sectors ?? 24, options.layers ?? 2, grading), [id]);
  if (isMeshRefusal(built)) throw new Error(built.message);
  return { doc: { ...added.document, entities: { ...added.document.entities, [id]: solid } }, id, domain: built };
}
