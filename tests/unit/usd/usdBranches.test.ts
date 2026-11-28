/** import_usd branch coverage: xformOp variants (invert, named, bad values), light and camera types, mirrored bakes, non-finite values (RV1 RV-M6). */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CommandResult } from '@core/commands/types';
import { type MeshSolidEntity, type LightEntity, createEmptyDocument } from '@core/model/types';
import { bakeBody } from '@core/commands/exchange/bakeBody';
import { IDENTITY, type Mat4 } from '@core/commands/exchange/gltfMath';

const doc0 = createEmptyDocument();
const importText = (body: string): CommandResult => execute(doc0, 'import_usd', { text: `#usda 1.0\n${body}` });
const TRI = ' int[] faceVertexCounts = [3]\n int[] faceVertexIndices = [0, 1, 2]\n point3f[] points = [(0, 0, 0), (1, 0, 0), (0, 1, 0)]\n';
const warnings = (r: CommandResult): string[] => ((r.data as { warnings?: Array<{ code: string }> }).warnings ?? []).map((w) => w.code);
const firstMesh = (r: CommandResult): MeshSolidEntity =>
  Object.values(r.document.entities).find((e): e is MeshSolidEntity => e.kind === 'mesh')!;
const withOps = (decls: string, order: string): CommandResult =>
  importText(`def Mesh "m"\n{\n${TRI}${decls}\n uniform token[] xformOpOrder = [${order}]\n}\n`);
const pos = (r: CommandResult): number[] =>
  firstMesh(r)
    .mesh.positions.slice(3, 6)
    .map((v) => Math.round(v * 1e6) / 1e6 + 0);

describe('import_usd: xformOp variants', () => {
  it('applies invert of translate, scale, rotateZ and orient', () => {
    expect(pos(withOps(' double3 xformOp:translate = (1, 2, 3)', '"!invert!xformOp:translate"'))).toEqual([0, -2, -3]);
    expect(pos(withOps(' double3 xformOp:scale = (2, 4, 8)', '"!invert!xformOp:scale"'))).toEqual([0.5, 0, 0]);
    expect(pos(withOps(' double xformOp:rotateZ = 90', '"!invert!xformOp:rotateZ"'))).toEqual([0, -1, 0]);
    expect(pos(withOps(' quatd xformOp:orient = (0.7071067811865476, 0, 0, 0.7071067811865476)', '"!invert!xformOp:orient"'))).toEqual([
      0, -1, 0,
    ]);
    expect(warnings(withOps(' double3 xformOp:translate = (1, 2, 3)', '"!invert!xformOp:translate"'))).toEqual([]);
  });

  it('applies rotateX / rotateY / rotateXYZ / rotateZYX / orient / transform', () => {
    expect(pos(withOps(' double xformOp:rotateX = 90', '"xformOp:rotateX"'))).toEqual([1, 0, 0]);
    expect(pos(withOps(' double xformOp:rotateY = 90', '"xformOp:rotateY"'))).toEqual([0, 0, -1]);
    expect(pos(withOps(' float3 xformOp:rotateXYZ = (0, 0, 90)', '"xformOp:rotateXYZ"'))).toEqual([0, 1, 0]);
    expect(pos(withOps(' float3 xformOp:rotateZYX = (0, 0, 90)', '"xformOp:rotateZYX"'))).toEqual([0, 1, 0]);
    expect(pos(withOps(' quatf xformOp:orient = (1, 0, 0, 0)', '"xformOp:orient"'))).toEqual([1, 0, 0]);
    const t = ' matrix4d xformOp:transform = ((1,0,0,0),(0,1,0,0),(0,0,1,0),(5,0,0,1))';
    expect(pos(withOps(t, '"xformOp:transform"'))).toEqual([6, 0, 0]);
  });

  it('warns and skips unsupported ops: invert of transform / rotateXYZ pivot, named ops, bad values, non-string entries', () => {
    const t = ' matrix4d xformOp:transform = ((1,0,0,0),(0,1,0,0),(0,0,1,0),(5,0,0,1))';
    for (const [decls, order] of [
      [t, '"!invert!xformOp:transform"'],
      [' double3 xformOp:translate:pivot = (1, 1, 1)', '"xformOp:translate:pivot"'],
      [' double xformOp:translate = 4', '"xformOp:translate"'],
      [' double xformOp:scale = 4', '"xformOp:scale"'],
      [' double xformOp:orient = 4', '"xformOp:orient"'],
      [' double xformOp:rotateX = (1, 2, 3)', '"xformOp:rotateX"'],
      [' double xformOp:rotateXYZ = 3', '"xformOp:rotateXYZ"'],
      [' double xformOp:transform = ((1,0),(0,1))', '"xformOp:transform"'],
      [' double xformOp:transform = ((1,0,0,0),(0,1,0,0),(0,0,1,0),(5,0,0))', '"xformOp:transform"'],
      [' double xformOp:bogus = 1', '"xformOp:bogus"'],
    ] as const)
      expect(warnings(withOps(decls, order)), order).toContain('USD_XFORM_UNSUPPORTED');
    expect(warnings(withOps('', '3, "xformOp:resetXformStack!", "other:translate"'))).toEqual([]);
    expect(warnings(importText(`def Mesh "m"\n{\n${TRI} uniform token xformOpOrder = "x"\n}\n`))).toEqual([]);
  });
});

describe('import_usd: lights and cameras', () => {
  const lights = (body: string): LightEntity[] =>
    Object.values(importText(`${body}def Mesh "m"\n{\n${TRI}}\n`).document.entities).filter((e): e is LightEntity => e.kind === 'light');
  it('maps each light type, the spot cone and the defaults', () => {
    expect(lights('def DistantLight "d"\n{\n float inputs:angle = 1\n bool inputs:shadow:enable = false\n}\n')[0]).toMatchObject({
      lightType: 'sun',
      castShadows: false,
    });
    expect(lights('def RectLight "r"\n{\n float inputs:width = 2\n float inputs:height = 3\n}\n')[0]).toMatchObject({
      lightType: 'area',
      width: 2,
      height: 3,
    });
    expect(lights('def DiskLight "r"\n{\n float inputs:radius = 1\n}\n')[0]).toMatchObject({ lightType: 'area', width: 2, height: 2 });
    expect(lights('def RectLight "r"\n{\n float inputs:width = -2\n float inputs:height = -3\n}\n')[0]).toMatchObject({
      width: 1,
      height: 1,
    });
    expect(lights('def SphereLight "s"\n{\n float inputs:radius = 0.2\n}\n')[0]).toMatchObject({ lightType: 'point' });
    expect(lights('def SphereLight "s"\n{\n float inputs:shaping:cone:angle = 120\n}\n')[0]).toMatchObject({ lightType: 'point' });
    expect(
      lights(
        'def SphereLight "s"\n{\n float inputs:shaping:cone:angle = 30\n float inputs:shaping:cone:softness = 2\n float inputs:exposure = 1\n}\n',
      )[0],
    ).toMatchObject({ lightType: 'spot', blend: 1, intensity: 2 });
  });

  it('keeps default colour when inputs:color is non-finite, skips an orthographic camera', () => {
    expect(lights('def SphereLight "s"\n{\n color3f inputs:color = (nan, 1, 1)\n}\n')[0]?.lightColor).toBe('#ffffff');
    const ortho = importText(`def Camera "c"\n{\n token projection = "orthographic"\n}\ndef Mesh "m"\n{\n${TRI}}\n`);
    expect(Object.values(ortho.document.entities).some((e) => e.kind === 'camera')).toBe(false);
    const persp = importText(
      `def Camera "c"\n{\n float focalLength = 35\n float fStop = 2.8\n float focusDistance = -1\n}\ndef Mesh "m"\n{\n${TRI}}\n`,
    );
    expect(Object.values(persp.document.entities).find((e) => e.kind === 'camera')).toMatchObject({
      focalLength: 35,
      fStop: 2.8,
      focusDistance: 10,
    });
  });
});

describe('bakeBody', () => {
  const mesh = {
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    indices: [0, 1, 2],
    uvs: [0, 0, 1, 0, 0, 1],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
  };
  const refuse = (name: string): never => {
    throw new Error(name);
  };
  const mirror: Mat4 = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  it('flips the winding of a mirrored bake and keeps uvs / normals', () => {
    const body = bakeBody('b', mesh, '#fff', null, mirror, refuse);
    expect(body.indices).toEqual([0, 2, 1]);
    expect(body.uvs).toHaveLength(6);
    expect(body.normals).toHaveLength(9);
  });
  it('drops non-finite uvs and normals, and handles meshes without them', () => {
    const bad = bakeBody('b', { ...mesh, uvs: [Number.NaN, 0, 1, 0, 0, 1], normals: [Number.NaN, 0, 1] }, '#fff', 2, IDENTITY, refuse);
    expect(bad.uvs).toBeUndefined();
    const bare = bakeBody('b', { ...mesh, uvs: null, normals: null }, '#fff', null, IDENTITY, refuse);
    expect(bare.uvs).toBeUndefined();
    expect(bare.normals).toBeUndefined();
  });
  it('refuses a transform that overflows', () => {
    const huge: Mat4 = [1e308, 0, 0, 0, 0, 1e308, 0, 0, 0, 0, 1e308, 0, 1e308, 0, 0, 1];
    expect(() => bakeBody('big', { ...mesh, positions: [1e308, 1e308, 1e308, 0, 0, 0, 1, 1, 1] }, '#fff', null, huge, refuse)).toThrow(
      'big',
    );
  });
});

describe('import_usd: non-finite attributes and reserved keys', () => {
  it('ignores non-finite display colours, emissive inputs and uvs', () => {
    const r = importText(
      `def Mesh "m"\n{\n${TRI} color3f[] primvars:displayColor = [(nan, 1, 1)]\n texCoord2f[] primvars:st = [(inf, 0), (0, 1), (1, 1)]\n}\n`,
    );
    expect(firstMesh(r).color).not.toMatch(/nan/i);
  });
  it('imports a layer whose metadata uses __proto__ without polluting prototypes', () => {
    const r = importText(`( __proto__ = { path = </x> } )\ndef Mesh "m" ( customData = { __proto__ = 1 } )\n{\n${TRI}}\n`);
    expect(r.affected.length).toBeGreaterThan(0);
    expect(({} as Record<string, unknown>)['path']).toBeUndefined();
  });
});

describe('light and camera entity builders', () => {
  it('build a named entity and refuse invalid fields', async () => {
    const { lightEntity, cameraEntity } = await import('@core/commands/exchange/sceneObjects');
    const light = { lightType: 'point', intensity: 1, lightColor: '#ffffff', castShadows: true, radius: 0 } as const;
    expect(lightEntity('l', light, [0, 0, 0], [0, 0, 0], 'bulb')).toMatchObject({ kind: 'light', name: 'bulb' });
    expect(lightEntity('l', light, [0, 0, 0], [0, 0, 0], '')).not.toHaveProperty('name');
    expect(lightEntity('l', { ...light, intensity: -1 }, [0, 0, 0], [0, 0, 0], undefined)).toBeNull();
    const camera = { focalLength: 50, sensorWidth: 36, sensorHeight: 24, focusDistance: 10 };
    expect(cameraEntity('c', camera, [0, 0, 0], [0, 0, 0], 'cam')).toMatchObject({ kind: 'camera', name: 'cam' });
    expect(cameraEntity('c', camera, [0, 0, 0], [0, 0, 0], undefined)).not.toHaveProperty('name');
    expect(cameraEntity('c', { ...camera, focalLength: -1 }, [0, 0, 0], [0, 0, 0], undefined)).toBeNull();
  });
});
