/** import_usd (RV1 §5e / §5f follow-ups): concave and collinear polygon faces are ear-clipped, PointInstancer points become instance arrays. */

import { describe, expect, it } from 'vitest';
import { execute, getCommand } from '@core/commands/registry';
import { decodedTransforms } from '@core/geometry/instanceArrays';
import { type CadDocument, type MeshSolidEntity, createEmptyDocument } from '@core/model/types';
import type { InstanceArray } from '@core/model/instanceArray';
import { pointInPolygon, polygonArea, type Point2 } from '@lib/polygon';
import { expectPure } from '../../helpers/expectNoOp';

const doc0 = createEmptyDocument();
const run = (body: string, params: Record<string, unknown> = {}): ReturnType<typeof execute> =>
  execute(doc0, 'import_usd', { text: `#usda 1.0\n(\n)\n${body}`, ...params });
const meshes = (r: ReturnType<typeof execute>): MeshSolidEntity[] =>
  r.document.order.map((id) => r.document.entities[id]!).filter((e): e is MeshSolidEntity => e.kind === 'mesh');
const warningCodes = (r: ReturnType<typeof execute>): string[] =>
  ((r.data as { warnings?: Array<{ code: string }> }).warnings ?? []).map((w) => w.code);

const faceMesh = (points: ReadonlyArray<readonly [number, number, number]>, extra = ''): string =>
  `def Mesh "m"\n{\n int[] faceVertexCounts = [${points.length}]\n int[] faceVertexIndices = [${points.map((_, i) => i).join(', ')}]\n` +
  ` point3f[] points = [${points.map((p) => `(${p.join(', ')})`).join(', ')}]\n${extra}}\n`;

/** Triangles of the mesh as 2D point triples (z dropped: the faces here are planar in z = 0). */
function triangles2D(mesh: MeshSolidEntity): Point2[][] {
  const { positions, indices } = mesh.mesh;
  const at = (i: number): Point2 => [positions[i * 3]!, positions[i * 3 + 1]!];
  const out: Point2[][] = [];
  for (let i = 0; i < indices.length; i += 3) out.push([at(indices[i]!), at(indices[i + 1]!), at(indices[i + 2]!)]);
  return out;
}

/** Sum of the triangle areas, every triangle counter-clockwise, every triangle centroid inside `polygon`. */
function expectCovers(mesh: MeshSolidEntity, polygon: readonly Point2[], count: number): void {
  const triangles = triangles2D(mesh);
  expect(triangles).toHaveLength(count);
  let total = 0;
  for (const t of triangles) {
    const signed = ((t[1]![0] - t[0]![0]) * (t[2]![1] - t[0]![1]) - (t[1]![1] - t[0]![1]) * (t[2]![0] - t[0]![0])) / 2;
    expect(signed).toBeGreaterThan(0);
    total += signed;
    const centroid: Point2 = [(t[0]![0] + t[1]![0] + t[2]![0]) / 3, (t[0]![1] + t[1]![1] + t[2]![1]) / 3];
    expect(pointInPolygon(centroid, polygon as Point2[])).toBe(true);
  }
  expect(total).toBeCloseTo(polygonArea(polygon as Point2[]), 9);
}

describe('import_usd: concave and collinear faces', () => {
  const L: ReadonlyArray<readonly [number, number, number]> = [
    [0, 0, 0],
    [4, 0, 0],
    [4, 1, 0],
    [1, 1, 0],
    [1, 3, 0],
    [0, 3, 0],
  ];
  const U: ReadonlyArray<readonly [number, number, number]> = [
    [0, 0, 0],
    [3, 0, 0],
    [3, 3, 0],
    [2, 3, 0],
    [2, 1, 0],
    [1, 1, 0],
    [1, 3, 0],
    [0, 3, 0],
  ];
  const flat = (p: ReadonlyArray<readonly [number, number, number]>): Point2[] => p.map((q) => [q[0], q[1]]);

  it('triangulates an L-shaped face into n - 2 triangles that cover exactly its area', () => {
    const result = run(faceMesh(L));
    expect(result.rejected).toBeUndefined();
    expect(result.data).toMatchObject({ triangles: 4 });
    expectCovers(meshes(result)[0]!, flat(L), 4);
  });

  it('triangulates a U-shaped face without a triangle across the notch', () => {
    const result = run(faceMesh(U));
    expect(result.data).toMatchObject({ triangles: 6 });
    expectCovers(meshes(result)[0]!, flat(U), 6);
  });

  it('triangulates a face drawn clockwise as seen from +z or lying in a vertical plane (best-fit plane)', () => {
    const wall = L.map(([x, y]) => [x, 0, y] as const);
    const result = run(faceMesh(wall));
    const mesh = meshes(result)[0]!;
    expect(mesh.mesh.indices).toHaveLength(12);
    const p = mesh.mesh.positions;
    let area = 0;
    for (let i = 0; i < 12; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => mesh.mesh.indices[i + k]!);
      const u = [0, 1, 2].map((k) => p[b! * 3 + k]! - p[a! * 3 + k]!);
      const v = [0, 1, 2].map((k) => p[c! * 3 + k]! - p[a! * 3 + k]!);
      area += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
    }
    expect(area).toBeCloseTo(polygonArea(flat(L)), 9);
  });

  it('handles collinear runs: a square with midpoints on every edge keeps its area', () => {
    const square: Array<readonly [number, number, number]> = [
      [0, 0, 0],
      [1, 0, 0],
      [2, 0, 0],
      [2, 1, 0],
      [2, 2, 0],
      [1, 2, 0],
      [0, 2, 0],
      [0, 1, 0],
    ];
    const result = run(faceMesh(square));
    const triangles = triangles2D(meshes(result)[0]!);
    const total = triangles.reduce(
      (sum, t) => sum + ((t[1]![0] - t[0]![0]) * (t[2]![1] - t[0]![1]) - (t[1]![1] - t[0]![1]) * (t[2]![0] - t[0]![0])) / 2,
      0,
    );
    expect(total).toBeCloseTo(4, 9);
    for (const t of triangles)
      expect(pointInPolygon([(t[0]![0] + t[1]![0] + t[2]![0]) / 3, (t[0]![1] + t[1]![1] + t[2]![1]) / 3], flat(square))).toBe(true);
  });

  it('keeps a convex quad as the fan it always was', () => {
    const quad = run(
      faceMesh([
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
        [0, 1, 0],
      ]),
    );
    expect(meshes(quad)[0]!.mesh.indices).toEqual([0, 1, 2, 0, 2, 3]);
  });

  it('flips the winding of a concave leftHanded face and keeps per-corner uvs / normals on the new triangles', () => {
    const uvs = L.map(([x, y]) => `(${x / 4}, ${y / 3})`).join(', ');
    const normals = L.map(() => '(0, 0, 1)').join(', ');
    const extra =
      ` uniform token orientation = "leftHanded"\n texCoord2f[] primvars:st = [${uvs}] ( interpolation = "faceVarying" )\n` +
      ` normal3f[] normals = [${normals}] ( interpolation = "faceVarying" )\n`;
    const mesh = meshes(run(faceMesh(L, extra)))[0]!;
    expect(mesh.mesh.indices).toHaveLength(12);
    expect(mesh.mesh.uvs).toHaveLength((mesh.mesh.positions.length / 3) * 2);
    expect(mesh.mesh.normals).toHaveLength(mesh.mesh.positions.length);
    const { positions, uvs: out, indices } = mesh.mesh;
    for (const i of indices) {
      expect(out![i * 2]).toBeCloseTo(positions[i * 3]! / 4, 9);
      expect(out![i * 2 + 1]).toBeCloseTo(positions[i * 3 + 1]! / 3, 9);
    }
    // flipped: every triangle is clockwise seen from +z
    for (const t of triangles2D(mesh))
      expect((t[1]![0] - t[0]![0]) * (t[2]![1] - t[0]![1]) - (t[1]![1] - t[0]![1]) * (t[2]![0] - t[0]![0])).toBeLessThan(0);
  });

  it('skips a zero-area face with USD_DEGENERATE_FACE and imports the good face of the same mesh', () => {
    const body =
      `def Mesh "m"\n{\n int[] faceVertexCounts = [3, 4]\n int[] faceVertexIndices = [0, 1, 2, 0, 0, 1, 1]\n` +
      ` point3f[] points = [(0,0,0), (1,0,0), (0,1,0)]\n}\n`;
    const bad = `def Mesh "line"\n{\n int[] faceVertexCounts = [3]\n int[] faceVertexIndices = [0, 1, 2]\n point3f[] points = [(0,0,0), (1,0,0), (2,0,0)]\n}\n`;
    const result = run(body);
    expect(result.data).toMatchObject({ triangles: 1 });
    expect(warningCodes(result)).toContain('USD_DEGENERATE_FACE');
    expect(run(bad).error?.code).toBe('USD_NO_GEOMETRY');
    expect(run(bad + body).data).toMatchObject({ meshEntities: 1 });
  });

  it('fans a self-intersecting (bow-tie) face with USD_FACE_FAN_FALLBACK instead of throwing', () => {
    const result = run(
      faceMesh([
        [0, 0, 0],
        [2, 2, 0],
        [2, 0, 0],
        [0, 2, 0],
        [-1, 1, 0],
      ]),
    );
    expect(result.rejected).toBeUndefined();
    expect(meshes(result)).toHaveLength(1);
    expect(warningCodes(result)).toContain('USD_FACE_FAN_FALLBACK');
  });

  it('fans a symmetric bow-tie (zero Newell normal) instead of calling it degenerate, and a pentagram is not convex', () => {
    const bow = run(
      faceMesh([
        [0, 0, 0],
        [2, 2, 0],
        [2, 0, 0],
        [0, 2, 0],
      ]),
    );
    expect(meshes(bow)).toHaveLength(1);
    expect(warningCodes(bow)).toContain('USD_FACE_FAN_FALLBACK');
    expect(warningCodes(bow)).not.toContain('USD_DEGENERATE_FACE');
    const star = [0, 2, 4, 1, 3].map((k) => [Math.cos((k * 2 * Math.PI) / 5), Math.sin((k * 2 * Math.PI) / 5), 0] as const);
    const pentagram = run(faceMesh(star));
    expect(meshes(pentagram)).toHaveLength(1);
    expect(warningCodes(pentagram)).toContain('USD_FACE_FAN_FALLBACK');
  });

  it('treats a near-collinear face as degenerate and a thin one as a face', () => {
    const line = run(
      faceMesh([
        [0, 0, 0],
        [1, 1e-17, 0],
        [2, 0, 0],
        [3, 1e-17, 0],
      ]),
    );
    expect(line.error?.code).toBe('USD_NO_GEOMETRY');
    const thin = run(
      faceMesh([
        [0, 0, 0],
        [4, 0, 0],
        [4, 1e-3, 0],
        [2, 5e-4, 0],
        [0, 1e-3, 0],
      ]),
    );
    expect(thin.data).toMatchObject({ triangles: 3 });
  });

  it('fans a concave face over 512 corners with USD_FACE_FAN_LARGE, not the self-intersection warning', () => {
    const n = 513;
    const ring = Array.from({ length: n }, (_, i) => {
      const r = i % 2 === 0 ? 10 : 6;
      return [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n), 0] as const;
    });
    const result = run(faceMesh(ring));
    expect(result.data).toMatchObject({ triangles: n - 2 });
    expect(warningCodes(result)).toContain('USD_FACE_FAN_LARGE');
    expect(warningCodes(result)).not.toContain('USD_FACE_FAN_FALLBACK');
  });

  it('infers faceVarying / uniform / vertex interpolation when the file does not declare it', () => {
    const tri = (extra: string): string =>
      faceMesh(
        [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
        ],
        extra,
      );
    const corner = meshes(
      run(
        tri(
          ' normal3f[] normals = [(0,0,1), (0,0,1), (0,0,1)]\n texCoord2f[] primvars:st = [(0,0), (1,0), (0,1)] ( interpolation = "vertex" )\n',
        ),
      ),
    )[0]!;
    expect(corner.mesh.normals).toHaveLength(9);
    expect(corner.mesh.uvs).toEqual([0, 0, 1, 0, 0, 1]);
    const face = meshes(run(tri(' normal3f[] normals = [(0,0,1), (0,0,1)]\n')))[0]!;
    expect(face.mesh.normals).toHaveLength(9);
  });

  it('is pure and the description no longer says concave polygons are unsupported', () => {
    expectPure(doc0, () => run(faceMesh(L)));
    expect(getCommand('import_usd')!.description).not.toContain('concave polygons are not supported');
    expect(getCommand('import_usd')!.description).toContain('ear-clipped');
  });
});

const PROTOS = `def Scope "P" { token visibility = "invisible"\n def Xform "A" { def Mesh "a" { int[] faceVertexCounts = [3]\n int[] faceVertexIndices = [0, 1, 2]\n point3f[] points = [(0,0,0), (1,0,0), (0,1,0)] } } }\n`;
const instancer = (attrs: string, extra = ''): string =>
  `${PROTOS}def PointInstancer "pi" ${extra}{\n rel prototypes = [</P/A>]\n${attrs}}\n`;

describe('import_usd: PointInstancer as an instance array', () => {
  const arrayOf = (doc: CadDocument): InstanceArray[] => Object.values(doc.instanceArrays ?? {});

  it('makes ONE array over the prototype component, with every point position and orientation, and no instance entity', () => {
    const half = Math.SQRT1_2;
    const result = run(
      instancer(
        ` point3f[] positions = [(0, 0, 0), (10, 0, 0), (20, 5, 1)]\n quath[] orientations = [(1, 0, 0, 0), (${half}, 0, 0, ${half}), (1, 0, 0, 0)]\n`,
      ),
    );
    expect(result.rejected).toBeUndefined();
    expect(result.data).toMatchObject({ instances: 0, components: 1, arrayInstances: 3, meshEntities: 0 });
    expect(result.affected).toEqual([]);
    const [array] = arrayOf(result.document);
    expect(arrayOf(result.document)).toHaveLength(1);
    expect(array!.count).toBe(3);
    expect(array!.name).toBe('pi');
    expect(array!.componentId in result.document.components).toBe(true);
    expect(array!.scale).toEqual([1, 1, 1]);
    const table = decodedTransforms(array!)!;
    expect(Array.from(table.slice(0, 3))).toEqual([0, 0, 0]);
    expect(Array.from(table.slice(12, 15))).toEqual([20, 5, 1]);
    expect(table[6 + 5]).toBeCloseTo(Math.PI / 2, 6);
    expect(result.summary).toContain('1 instance array');
  });

  it('splits per prototype and per distinct scale, keeping per-point scales', () => {
    const body =
      `def Scope "P" { token visibility = "invisible"\n def Xform "A" { def Mesh "a" { int[] faceVertexCounts = [3]\n int[] faceVertexIndices = [0, 1, 2]\n point3f[] points = [(0,0,0), (1,0,0), (0,1,0)] } }\n` +
      ` def Xform "B" { def Mesh "b" { int[] faceVertexCounts = [3]\n int[] faceVertexIndices = [0, 1, 2]\n point3f[] points = [(0,0,0), (2,0,0), (0,2,0)] } } }\n` +
      `def PointInstancer "pi" {\n rel prototypes = [</P/A>, </P/B>]\n point3f[] positions = [(0,0,0), (1,0,0), (2,0,0), (3,0,0)]\n int[] protoIndices = [0, 1, 0, 0]\n` +
      ` float3[] scales = [(1,1,1), (1,1,1), (2,2,2), (1,1,1)]\n}\n`;
    const result = run(body);
    expect(result.data).toMatchObject({ components: 2, arrayInstances: 4 });
    const arrays = arrayOf(result.document);
    expect(arrays.map((a) => [a.name, a.count, a.scale])).toEqual([
      ['pi_0', 2, [1, 1, 1]],
      ['pi_1', 1, [1, 1, 1]],
      ['pi_2', 1, [2, 2, 2]],
    ]);
    expect(arrays[0]!.componentId).toBe(arrays[2]!.componentId);
    expect(arrays[0]!.componentId).not.toBe(arrays[1]!.componentId);
  });

  it('applies the parent transform and the layer unit to positions and scales', () => {
    const body =
      `${PROTOS}def Xform "w" { double3 xformOp:translate = (100, 0, 0)\n double3 xformOp:scale = (2, 2, 2)\n uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:scale"]\n` +
      ` def PointInstancer "pi" { rel prototypes = [</P/A>]\n point3f[] positions = [(1, 0, 0)] } }\n`;
    const [array] = arrayOf(run(body).document);
    expect(array!.scale).toEqual([2, 2, 2]);
    expect(Array.from(decodedTransforms(array!)!.slice(0, 3))).toEqual([102, 0, 0]);
  });

  it('skips the points of invisibleIds (by id when ids is given, else by index) with a warning', () => {
    const base = ` point3f[] positions = [(0,0,0), (1,0,0), (2,0,0)]\n`;
    const byIndex = run(instancer(`${base} int64[] invisibleIds = [1]\n`));
    expect(arrayOf(byIndex.document)[0]!.count).toBe(2);
    expect(Array.from(decodedTransforms(arrayOf(byIndex.document)[0]!)!.slice(6, 9))).toEqual([2, 0, 0]);
    expect(warningCodes(byIndex)).toContain('USD_INVISIBLE_POINTS_SKIPPED');
    const byId = run(instancer(`${base} int64[] ids = [10, 11, 12]\n int64[] invisibleIds = [10, 12]\n`));
    expect(arrayOf(byId.document)[0]!.count).toBe(1);
    expect(Array.from(decodedTransforms(arrayOf(byId.document)[0]!)!.slice(0, 3))).toEqual([1, 0, 0]);
  });

  it('bakes a mirrored point into a mesh and counts a zero-scale one as skipped, the rest stay in the array', () => {
    const result = run(instancer(` point3f[] positions = [(0,0,0), (5,0,0), (9,0,0)]\n float3[] scales = [(1,1,1), (-1,1,1), (0,1,1)]\n`));
    expect(result.data).toMatchObject({ arrayInstances: 1, meshEntities: 1, skippedInstances: 1 });
    expect(arrayOf(result.document)[0]!.count).toBe(1);
  });

  it('turns scale variants beyond the per-instancer cap into instance entities', () => {
    const n = 70;
    const positions = Array.from({ length: n }, (_, i) => `(${i}, 0, 0)`).join(', ');
    const scales = Array.from({ length: n }, (_, i) => `(${1 + i / 100}, 1, 1)`).join(', ');
    const result = run(instancer(` point3f[] positions = [${positions}]\n float3[] scales = [${scales}]\n`));
    expect(arrayOf(result.document)).toHaveLength(64);
    expect(result.data).toMatchObject({ instances: 6, arrayInstances: 64 });
  });

  it('refuses nothing it cannot place: no prototypes or no positions is skipped, a prototype without mesh makes no array', () => {
    expect(run(`def PointInstancer "pi" { point3f[] positions = [(0,0,0)] }\n`).error?.code).toBe('USD_NO_GEOMETRY');
    const empty = run(`def Xform "E" {}\n${instancer(' point3f[] positions = [(0,0,0)]\n').replace('</P/A>', '</E>')}`);
    expect(empty.error?.code).toBe('USD_NO_GEOMETRY');
    expect(empty.document.instanceArrays).toBeUndefined();
  });

  it('counts instanceable placements and array members together against the instance limit', () => {
    const ref = (name: string): string => `def Xform "${name}" ( instanceable = true prepend references = </P/A> ) {}\n`;
    const rows = (count: number): string => Array.from({ length: count }, () => '(0,0,0)').join(',');
    const instancerOf = (count: number): string =>
      `def PointInstancer "pi" {\n rel prototypes = [</P/A>]\n point3f[] positions = [${rows(count)}]\n}\n`;
    // placements first, then an instancer that pushes the total past the limit
    const refsFirst = run(`${PROTOS}${ref('r1')}${ref('r2')}${instancerOf(999_999)}`);
    expect(refsFirst.error?.code).toBe('USD_LIMIT');
    expect(refsFirst.document).toBe(doc0);
    // array members first, then placements
    const arrayFirst = run(`${PROTOS}${instancerOf(999_999)}${ref('r1')}${ref('r2')}`);
    expect(arrayFirst.error?.code).toBe('USD_LIMIT');
    expect(arrayFirst.document).toBe(doc0);
  });

  it('refuses a point count over the instance limit with USD_LIMIT', () => {
    const rows = Array.from({ length: 1_000_001 }, () => '(0,0,0)').join(',');
    const result = run(instancer(` point3f[] positions = [${rows}]\n`));
    expect(result.error?.code).toBe('USD_LIMIT');
  });
});
