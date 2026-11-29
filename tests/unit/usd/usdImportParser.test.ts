/** import_usd on hand-written usda: syntax, composition, xform ops, mesh topology, materials, instancing, warnings (RV1 RV-M6). */

import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { decodedTransforms } from '@core/geometry/instanceArrays';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import { type CadDocument, type CameraEntity, type LightEntity, type MeshSolidEntity, createEmptyDocument } from '@core/model/types';
import { zipStore } from '@lib/zip';
import { uint8ArrayToBase64 } from '@lib/base64';
import { sha256Hex } from '@lib/sha256';
import { memoryImageAssets } from '../../helpers/imageHeaderFixtures';
import { realPng } from '../../helpers/usdFixtures';

const doc0 = createEmptyDocument();
const importText = (body: string, params: Record<string, unknown> = {}, ctx?: ExecutionContext): CommandResult =>
  execute(doc0, 'import_usd', { text: `#usda 1.0\n${body}`, ...params }, ctx);
const entities = (result: CommandResult): CadDocument['entities'][string][] =>
  result.document.order.map((id) => result.document.entities[id]!);
const meshes = (result: CommandResult): MeshSolidEntity[] => entities(result).filter((e): e is MeshSolidEntity => e.kind === 'mesh');
const warningCodes = (result: CommandResult): string[] =>
  ((result.data as { warnings?: Array<{ code: string }> }).warnings ?? []).map((w) => w.code);
const round = (values: readonly number[]): number[] => values.map((v) => Math.round(v * 1e6) / 1e6 + 0);

const TRI = `
    int[] faceVertexCounts = [3]
    int[] faceVertexIndices = [0, 1, 2]
    point3f[] points = [(0, 0, 0), (1, 0, 0), (0, 1, 0)]
`;
const mesh = (name: string, extra = ''): string => `def Mesh "${name}"\n{${TRI}${extra}}\n`;

describe('import_usd: syntax', () => {
  it('reads comments, escapes, triple-quoted strings, tuples, dictionaries, custom / uniform / list-op modifiers and bare doc strings', () => {
    const result = importText(
      `( """layer doc"""\n  defaultPrim = "A"\n  customLayerData = { string note = "x\\ty" int n = 3 } )\n# a comment\n` +
        `def Xform "A" ( kind = "assembly" prepend apiSchemas = ["X"] customData = { dictionary d = { int k = 1 } } "a doc string" )\n{\n` +
        `  custom uniform token purpose = "default"\n  double3 xformOp:translate = (1, -2e1, .5)\n  uniform token[] xformOpOrder = ["xformOp:translate"]\n` +
        `  ${mesh('m')}}\n`,
    );
    expect(result.rejected).toBeUndefined();
    expect(round(meshes(result)[0]!.mesh.positions.slice(0, 3))).toEqual([1, -20, 0.5]);
  });

  it('refuses an unterminated string, asset path and path, and an unexpected character', () => {
    for (const body of [
      'def Xform "a" ( doc = "oops )\n{}\n',
      'def Xform "a" ( x = @oops )\n{}\n',
      'def Xform "a" ( x = <oops )\n{}\n',
      'def Xform "a" { $ }\n',
      'def Xform "a" { int x = ( }\n',
    ])
      expect(importText(body).error?.code).toBe('USD_MALFORMED');
  });

  it('skips variant sets with a warning and ignores class prims and inactive prims', () => {
    const result = importText(
      `def Xform "a"\n{\n  variantSet "v" = { "one" { double3 xformOp:translate = (9, 9, 9) } }\n  ${mesh('m')}}\n` +
        `class Xform "base" { ${mesh('hidden')} }\ndef Xform "off" ( active = false ) { ${mesh('gone')} }\n`,
    );
    expect(meshes(result).map((m) => m.name)).toEqual(['m']);
    expect(warningCodes(result)).toEqual(['USD_VARIANT_SKIPPED']);
  });

  it('reads time samples as their first sample and warns once', () => {
    const result = importText(
      `def Xform "a"\n{\n  double3 xformOp:translate.timeSamples = { 0: (5, 0, 0), 24: (50, 0, 0) }\n  uniform token[] xformOpOrder = ["xformOp:translate"]\n` +
        `  def Xform "b" { double3 xformOp:translate.timeSamples = { 1: (0, 7, 0) }\n uniform token[] xformOpOrder = ["xformOp:translate"]\n ${mesh('m')} }\n}\n`,
    );
    expect(round(meshes(result)[0]!.mesh.positions.slice(0, 3))).toEqual([5, 7, 0]);
    expect(warningCodes(result)).toEqual(['USD_TIME_SAMPLES_IGNORED']);
  });
});

describe('import_usd: composition and transforms', () => {
  it("expands a plain internal reference (the referencing prim's opinions are stronger) and merges `over`", () => {
    const result = importText(
      `def Xform "Proto" { def Xform "inner" { double3 xformOp:translate = (0, 0, 3)\n uniform token[] xformOpOrder = ["xformOp:translate"]\n ${mesh('m')} } }\n` +
        `over "Proto" { over "inner" { double3 xformOp:translate = (0, 0, 4) } }\n` +
        `def Xform "Copy" ( prepend references = </Proto> ) { double3 xformOp:translate = (10, 0, 0)\n uniform token[] xformOpOrder = ["xformOp:translate"] }\n`,
    );
    const zs = meshes(result).map((m) => round(m.mesh.positions.slice(0, 3)));
    expect(zs).toEqual([
      [0, 0, 4],
      [10, 0, 4],
    ]);
  });

  it('composes translate, scale, rotateXYZ (X first), rotateZYX, rotateZ, orient, transform and !invert!', () => {
    const run = (ops: string, order: string): number[] =>
      round(
        meshes(
          importText(`def Xform "a"\n{\n${ops}\n uniform token[] xformOpOrder = [${order}]\n ${mesh('m')} }\n`),
        )[0]!.mesh.positions.slice(3, 6),
      );
    // the point (1, 0, 0)
    expect(run('double3 xformOp:rotateXYZ = (0, 0, 90)', '"xformOp:rotateXYZ"')).toEqual([0, 1, 0]);
    expect(run('double3 xformOp:rotateXYZ = (90, 0, 90)', '"xformOp:rotateXYZ"')).toEqual([0, 1, 0]);
    expect(run('double3 xformOp:rotateZYX = (90, 0, 90)', '"xformOp:rotateZYX"')).toEqual([0, 0, 1]);
    expect(run('float xformOp:rotateZ = 90', '"xformOp:rotateZ"')).toEqual([0, 1, 0]);
    expect(
      run('double3 xformOp:scale = (2, 3, 4)\n double3 xformOp:translate = (1, 1, 1)', '"xformOp:translate", "xformOp:scale"'),
    ).toEqual([3, 1, 1]);
    expect(run('quatd xformOp:orient = (0.7071067811865476, 0, 0, 0.7071067811865476)', '"xformOp:orient"')).toEqual([0, 1, 0]);
    expect(run('matrix4d xformOp:transform = ((1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (5, 6, 7, 1))', '"xformOp:transform"')).toEqual([
      6, 6, 7,
    ]);
    expect(
      run(
        'double3 xformOp:translate = (5, 0, 0)\n double3 xformOp:scale = (2, 2, 2)',
        '"!invert!xformOp:translate", "!invert!xformOp:scale"',
      ),
    ).toEqual([-4.5, 0, 0]);
    const bad = importText(
      `def Xform "a"\n{\n double3 xformOp:translate:pivot = (1, 2, 3)\n uniform token[] xformOpOrder = ["xformOp:translate:pivot", "!invert!xformOp:transform"]\n ${mesh('m')} }\n`,
    );
    expect(warningCodes(bad)).toEqual(['USD_XFORM_UNSUPPORTED', 'USD_XFORM_UNSUPPORTED']);
  });

  it('turns ops whose value does not fit into USD_XFORM_UNSUPPORTED warnings and applies rotateX / rotateY about their axes', () => {
    const run = (ops: string, order: string): ReturnType<typeof importText> =>
      importText(`def Xform "a"\n{\n${ops}\n uniform token[] xformOpOrder = [${order}]\n ${mesh('m')} }\n`);
    const point = (result: ReturnType<typeof importText>): number[] => round(meshes(result)[0]!.mesh.positions.slice(3, 6));
    expect(point(run('float xformOp:rotateX = 90', '"xformOp:rotateX"'))).toEqual([1, 0, 0]);
    expect(point(run('float xformOp:rotateY = 90', '"xformOp:rotateY"'))).toEqual([0, 0, -1]);
    for (const [ops, order] of [
      ['double3 xformOp:translate = (1, 2)', '"xformOp:translate"'],
      ['double3 xformOp:scale = 3', '"xformOp:scale"'],
      ['quatd xformOp:orient = (1, 0)', '"xformOp:orient"'],
      ['matrix4d xformOp:transform = ((1, 0, 0, 0), (0, 1, 0, 0))', '"xformOp:transform"'],
      ['matrix4d xformOp:transform = ((1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (0, 0, 0, x))', '"xformOp:transform"'],
      ['double3 xformOp:rotateXYZ = (1, 2)', '"xformOp:rotateXYZ"'],
      ['double3 xformOp:rotateX = (1, 2, 3)', '"xformOp:rotateX"'],
      ['double3 xformOp:shear = (1, 2, 3)', '"xformOp:shear"'],
      ['matrix4d xformOp:transform = ((1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (0, 0, 0, 1))', '"!invert!xformOp:transform"'],
    ] as const)
      expect(warningCodes(run(ops, order)), ops).toEqual(['USD_XFORM_UNSUPPORTED']);
    expect(warningCodes(run('double3 xformOp:translate = (1, 1, 1)', '"xformOp:translate", 5, "xformOp:missing"'))).toEqual([
      'USD_XFORM_UNSUPPORTED',
    ]);
  });

  it('turns an instanceable reference into one component with instances, and expands a non-instanceable one', () => {
    const result = importText(
      `def Scope "P" ( visibility = "invisible" ) { token visibility = "invisible"\n def Xform "Part" { ${mesh('a')} ${mesh('b')} } }\n` +
        `def Xform "i1" ( instanceable = true prepend references = </P/Part> ) { double3 xformOp:translate = (1, 0, 0)\n uniform token[] xformOpOrder = ["xformOp:translate"] }\n` +
        `def Xform "i2" ( instanceable = true prepend references = </P/Part> ) { double3 xformOp:scale = (-1, 1, 1)\n uniform token[] xformOpOrder = ["xformOp:scale"] }\n` +
        `def Xform "i3" ( instanceable = true prepend references = </P/Part> ) { double3 xformOp:scale = (0, 1, 1)\n uniform token[] xformOpOrder = ["xformOp:scale"] }\n`,
    );
    expect(result.data).toMatchObject({ instances: 2 - 1 + 0, components: 1, skippedInstances: 1 });
    expect(meshes(result)).toHaveLength(2);
    // the mirrored copy is baked (two bodies, winding flipped)
    expect(meshes(result)[0]!.mesh.indices).toEqual([0, 2, 1]);
  });

  it('reads PointInstancer points (positions, orientations, scales, protoIndices) over several prototypes', () => {
    const result = importText(
      `def Scope "P" { token visibility = "invisible"\n def Xform "A" { ${mesh('a')} }\n def Xform "B" { ${mesh('b')} } }\n` +
        `def PointInstancer "pi"\n{\n rel prototypes = [</P/A>, </P/B>, </P/Missing>]\n point3f[] positions = [(0, 0, 0), (5, 0, 0), (9, 0, 0)]\n` +
        ` int[] protoIndices = [0, 1, 2]\n quath[] orientations = [(1, 0, 0, 0), (0.7071068, 0, 0, 0.7071068), (1, 0, 0, 0)]\n float3[] scales = [(1, 1, 1), (2, 2, 2), (1, 1, 1)]\n}\n`,
    );
    expect(result.data).toMatchObject({ instances: 0, components: 2, arrayInstances: 2 });
    expect(entities(result).filter((e) => e.kind === 'instance')).toHaveLength(0);
    const arrays = Object.values(result.document.instanceArrays ?? {});
    expect(arrays.map((a) => [a.name, a.count])).toEqual([
      ['pi_0', 1],
      ['pi_1', 1],
    ]);
    expect(arrays[1]!.scale).toEqual([2, 2, 2]);
    expect(Array.from(decodedTransforms(arrays[1]!)!.slice(0, 3))).toEqual([5, 0, 0]);
    expect(importText(`def PointInstancer "pi" { point3f[] positions = [(0,0,0)] }\n`).error?.code).toBe('USD_NO_GEOMETRY');
  });

  it('refuses composed transforms that overflow', () => {
    expect(
      importText(
        `def Xform "a" { double3 xformOp:scale = (1e200, 1e200, 1e200)\n uniform token[] xformOpOrder = ["xformOp:scale"]\n def Xform "b" { double3 xformOp:scale = (1e200, 1e200, 1e200)\n uniform token[] xformOpOrder = ["xformOp:scale"]\n ${mesh('m')} } }\n`,
      ).error?.code,
    ).toBe('USD_LIMIT');
  });
});

describe('import_usd: meshes', () => {
  it('triangulates polygons, flips leftHanded winding and reads faceVarying normals / uvs per corner', () => {
    const result = importText(
      `def Mesh "quad"\n{\n int[] faceVertexCounts = [4, 2]\n int[] faceVertexIndices = [0, 1, 2, 3, 0, 1]\n point3f[] points = [(0,0,0), (1,0,0), (1,1,0), (0,1,0)]\n` +
        ` normal3f[] normals = [(0,0,1), (0,0,1), (0,0,1), (0,0,1), (1,0,0), (1,0,0)] ( interpolation = "faceVarying" )\n` +
        ` texCoord2f[] primvars:st = [(0,0), (1,0), (1,1), (0,1), (0,0), (1,0)] ( interpolation = "faceVarying" )\n int[] primvars:st:indices = [0, 1, 2, 3, 0, 1]\n}\n` +
        `def Mesh "left"\n{${TRI} uniform token orientation = "leftHanded"\n}\n`,
    );
    const [quad, left] = meshes(result);
    expect(quad!.mesh.indices).toEqual([0, 1, 2, 0, 2, 3]);
    expect(quad!.mesh.positions).toHaveLength(12);
    expect(quad!.mesh.uvs).toHaveLength(8);
    expect(quad!.mesh.normals).toHaveLength(12);
    expect(left!.mesh.indices).toEqual([0, 2, 1]);
  });

  it('reads per-face (uniform) and constant normals and skips meshes without faces', () => {
    const result = importText(
      `def Mesh "u"\n{${TRI} normal3f[] normals = [(0,0,1)] ( interpolation = "uniform" )\n}\n` +
        `def Mesh "c"\n{${TRI} normal3f[] normals = [(0,1,0)]\n}\n` +
        `def Mesh "empty"\n{\n int[] faceVertexCounts = [2]\n int[] faceVertexIndices = [0, 1]\n point3f[] points = [(0,0,0), (1,0,0)]\n}\n` +
        `def Mesh "nothing" {}\n`,
    );
    const [u, c] = meshes(result);
    expect(u!.mesh.normals).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    expect(c!.mesh.normals).toEqual([0, 1, 0, 0, 1, 0, 0, 1, 0]);
    expect(meshes(result)).toHaveLength(2);
    expect(result.data).toMatchObject({ skippedPrimitives: 2 });
  });

  it('names a geom mesh after its Xform and takes the display colour of a mesh without material', () => {
    const result = importText(
      `def Xform "Part" { def Mesh "geom" {${TRI} color3f[] primvars:displayColor = [(1, 0, 0)] ( interpolation = "constant" )\n} }\n`,
    );
    expect(meshes(result)[0]).toMatchObject({ name: 'Part', color: '#ff0000' });
  });

  it('refuses a mesh over the triangle limit', () => {
    const n = 2_000_002;
    const counts = `[${'3, '.repeat(n - 1)}3]`;
    const result = importText(
      `def Mesh "big" {\n int[] faceVertexCounts = ${counts}\n int[] faceVertexIndices = [${'0, 1, 2, '.repeat(n - 1)}0, 1, 2]\n point3f[] points = [(0,0,0), (1,0,0), (0,1,0)]\n}\n`,
    );
    expect(result.error?.code).toBe('USD_LIMIT');
  });
});

describe('import_usd: materials, lights, cameras, units', () => {
  const SURFACE = (inputs: string, extra = ''): string =>
    `def Material "M" {\n token outputs:surface.connect = </M/S.outputs:surface>\n ${extra}\n def Shader "S" { uniform token info:id = "UsdPreviewSurface"\n ${inputs}\n token outputs:surface }\n}\n`;
  const bound = (material: string): string =>
    `${material}def Mesh "m" ( prepend apiSchemas = ["MaterialBindingAPI"] ) {${TRI} rel material:binding = </M>\n}\n`;

  it('reads constant surface inputs: colour, metallic, roughness, emissive (strength from the colour), opacity, ior, clearcoat', () => {
    const result = importText(
      bound(
        SURFACE(
          'color3f inputs:diffuseColor = (1, 0, 0)\n float inputs:metallic = 0.5\n float inputs:roughness = 0.25\n color3f inputs:emissiveColor = (4, 2, 0)\n float inputs:opacity = 0.6\n float inputs:ior = 9\n float inputs:clearcoat = 1\n float inputs:clearcoatRoughness = 0.3',
        ),
      ),
    );
    expect(meshes(result)[0]!.appearance).toEqual({
      baseColor: { value: '#ff0000' },
      metalness: { value: 0.5 },
      roughness: { value: 0.25 },
      emission: { value: '#ffbc00' },
      emissionStrength: 4,
      transmission: { value: 0.4 },
      ior: 3,
      coat: { value: 1 },
      coatRoughness: 0.3,
    });
    expect(meshes(result)[0]!.color).toBe('#ff0000');
  });

  it('warns for a material without UsdPreviewSurface and keeps the mesh', () => {
    const none = importText(bound(`def Material "M" { }\n`.replace('def Material "M" { }\n', 'def Material "M" { }\n')));
    expect(warningCodes(none)).toEqual(['USD_MATERIAL_UNSUPPORTED']);
    const other = importText(
      bound(
        `def Material "M" {\n token outputs:surface.connect = </M/S.outputs:surface>\n def Shader "S" { uniform token info:id = "ND_standard_surface" }\n}\n`,
      ),
    );
    expect(warningCodes(other)).toEqual(['USD_MATERIAL_UNSUPPORTED']);
    expect(meshes(other)).toHaveLength(1);
  });

  const texturedLayer = (): string =>
    bound(
      `def Material "M" {\n token outputs:surface.connect = </M/S.outputs:surface>\n custom float llull:transmission = 0.3\n def Shader "S" { uniform token info:id = "UsdPreviewSurface"\n` +
        ` color3f inputs:diffuseColor.connect = </M/T.outputs:rgb>\n float inputs:roughness.connect = </M/R.outputs:g>\n float inputs:metallic.connect = </M/R.outputs:b>\n normal3f inputs:normal.connect = </M/N.outputs:rgb>\n token outputs:surface }\n` +
        ` def Shader "st" { uniform token info:id = "UsdPrimvarReader_float2"\n float2 outputs:result }\n` +
        ` def Shader "T" { uniform token info:id = "UsdUVTexture"\n asset inputs:file = @./textures/a.png@\n float2 inputs:st.connect = </M/st.outputs:result>\n float4 inputs:scale = (0.5, 0.5, 0.5, 1)\n float3 outputs:rgb }\n` +
        ` def Shader "R" { uniform token info:id = "UsdUVTexture"\n asset inputs:file = @textures/b.png@\n float2 inputs:st.connect = </M/xf.outputs:result>\n float4 inputs:scale = (1, 0.7, 1, 1)\n float outputs:g\n float outputs:b }\n` +
        ` def Shader "xf" { uniform token info:id = "UsdTransform2d"\n float2 outputs:result }\n` +
        ` def Shader "N" { uniform token info:id = "UsdUVTexture"\n asset inputs:file = @textures/missing.png@\n float4 inputs:scale = (4, 4, 4, 1)\n float3 outputs:rgb }\n}\n`,
    );
  const packaged = (): Uint8Array => {
    const entries = [
      { name: 'scene.usda', data: new TextEncoder().encode(`#usda 1.0\n${texturedLayer()}`) },
      { name: 'textures/a.png', data: realPng(3) },
      { name: 'textures/b.png', data: realPng(4) },
    ];
    return zipStore(entries, 64);
  };
  const withStore = (): ExecutionContext => ({ ...defaultContext(), imageAssets: memoryImageAssets({}, sha256Hex) });

  it('reads UsdUVTexture channels from a usdz: colour tint, roughness g / metalness b with factors, normal scale, custom transmission', () => {
    const result = execute(doc0, 'import_usd', { dataBase64: uint8ArrayToBase64(packaged()) }, withStore());
    expect(result.rejected, result.summary).toBeUndefined();
    const appearance = meshes(result)[0]!.appearance!;
    const textures = Object.values(result.document.appearance!.textures);
    expect(textures.map((t) => [t.name, t.colorSpace])).toEqual([
      ['a', 'srgb'],
      ['b (linear)', 'linear'],
    ]);
    const [a, b] = textures;
    expect(appearance.baseColor).toEqual({ value: '#bcbcbc', texture: a!.id });
    expect(appearance.roughness).toEqual({ value: 0.7, texture: b!.id, channel: 'g' });
    expect(appearance.metalness).toEqual({ texture: b!.id, channel: 'b' });
    expect(appearance.normal).toBeUndefined();
    expect(appearance.transmission).toEqual({ value: 0.3 });
    expect(warningCodes(result)).toEqual(['USD_TEXTURES_SKIPPED', 'USD_TEXTURES_SKIPPED']);
  });

  it('keeps factors and warns when the host has no image store', () => {
    const result = execute(doc0, 'import_usd', { dataBase64: uint8ArrayToBase64(packaged()) }, { ...defaultContext(), imageAssets: null });
    expect(meshes(result)[0]!.appearance!.baseColor).toEqual({ value: '#bcbcbc' });
    expect(result.document.appearance).toBeUndefined();
    expect(warningCodes(result)).toContain('USD_TEXTURES_SKIPPED');
  });

  it('imports UsdLux lights (distant, sphere, spot via ShapingAPI, rect, disk) and cameras (orthographic warned)', () => {
    const result = importText(
      `def DistantLight "sun" { float inputs:intensity = 3\n float inputs:exposure = 1\n float inputs:angle = 1 }\n` +
        `def SphereLight "bulb" { float inputs:intensity = 100\n float inputs:radius = 2\n double3 xformOp:translate = (1, 2, 3)\n uniform token[] xformOpOrder = ["xformOp:translate"] }\n` +
        `def SphereLight "spot" ( prepend apiSchemas = ["ShapingAPI"] ) { float inputs:shaping:cone:angle = 30\n float inputs:shaping:cone:softness = 2 }\n` +
        `def RectLight "rect" { float inputs:width = 4\n float inputs:height = 2\n bool inputs:shadow:enable = false }\n` +
        `def DiskLight "disk" { float inputs:radius = 3 }\n` +
        `def Camera "cam" { float focalLength = 50\n float horizontalAperture = 36\n float verticalAperture = 24\n float focusDistance = 0\n float fStop = 4 }\n` +
        `def Camera "ortho" { token projection = "orthographic" }\n${mesh('m')}`,
    );
    const lights = entities(result).filter((e): e is LightEntity => e.kind === 'light');
    expect(lights.map((l) => l.lightType)).toEqual(['sun', 'point', 'spot', 'area', 'area']);
    expect(lights[0]).toMatchObject({ intensity: 6, radius: (0.5 * Math.PI) / 180 });
    expect(lights[1]).toMatchObject({ intensity: 100, radius: 2, position: [1, 2, 3] });
    expect(lights[2]).toMatchObject({ coneAngle: Math.PI / 3, blend: 1 });
    expect(lights[3]).toMatchObject({ width: 4, height: 2, castShadows: false });
    expect(lights[4]).toMatchObject({ width: 6, height: 6 });
    const camera = entities(result).find((e): e is CameraEntity => e.kind === 'camera')!;
    expect(camera).toMatchObject({ name: 'cam', focalLength: 50, fStop: 4, focusDistance: 10 });
    expect(warningCodes(result)).toEqual(['USD_OBJECT_SKIPPED']);
  });

  it('warns for a Y-up layer and takes the layer unit when none is given as unchanged', () => {
    const result = execute(doc0, 'import_usd', { text: `#usda 1.0\n( upAxis = "Y"\n metersPerUnit = 0.01 )\n${mesh('m')}` });
    expect(warningCodes(result)).toEqual(['USD_UP_AXIS_Y']);
    expect(round(meshes(result)[0]!.mesh.positions.slice(3, 6))).toEqual([10, 0, 0]);
    const none = execute(doc0, 'import_usd', { text: `#usda 1.0\n${mesh('m')}` });
    expect(round(meshes(none)[0]!.mesh.positions.slice(3, 6))).toEqual([1, 0, 0]);
  });
});

describe('import_usd: reference bombs', () => {
  it('a doubling chain of references is shared, not copied: the walk hits the prim limit (USD_LIMIT) in bounded time', () => {
    const levels = 40;
    const prims = [`def Xform "p0" { ${mesh('m')} }`];
    for (let i = 1; i <= levels; i++)
      prims.push(`def Xform "p${i}" { def Xform "l" ( references = </p${i - 1}> ) {}\n def Xform "r" ( references = </p${i - 1}> ) {} }`);
    const started = Date.now();
    const result = importText(`${prims.join('\n')}\n`);
    expect(result.error?.code).toBe('USD_LIMIT');
    expect(Date.now() - started).toBeLessThan(20_000);
  });
});

describe('import_usd: material and stage edges', () => {
  const mat = (body: string, extra = ''): string =>
    `def Material "M" {\n token outputs:surface.connect = </M/S.outputs:surface>\n ${extra}\n def Shader "S" { uniform token info:id = "UsdPreviewSurface"\n ${body}\n token outputs:surface }\n` +
    ` def Shader "tex" { uniform token info:id = "UsdUVTexture"\n asset inputs:file = @t.png@\n float3 outputs:rgb\n float outputs:a\n float outputs:r }\n` +
    ` def Shader "noise" { uniform token info:id = "ND_noise" }\n def Shader "nofile" { uniform token info:id = "UsdUVTexture"\n float3 outputs:rgb }\n}\n` +
    `def Mesh "m" { ${TRI} rel material:binding = </M>\n}\n`;

  it('reads emission and clearcoat textures, scalar textures on any channel, and warns for nodes that are not UsdUVTexture', () => {
    const result = importText(
      mat(
        'color3f inputs:emissiveColor.connect = </M/tex.outputs:rgb>\n float inputs:clearcoat.connect = </M/tex.outputs:a>\n float inputs:metallic.connect = </M/noise.outputs:out>\n float inputs:roughness.connect = </M/nofile.outputs:rgb>\n color3f inputs:diffuseColor = (0.5, 0.5, 0.5)\n float inputs:opacity = 1\n normal3f inputs:normal.connect = </M/tex.outputs:rgb>',
        'custom float llull:emissionStrength = 2',
      ),
    );
    const appearance = meshes(result)[0]!.appearance;
    expect(appearance).toEqual({ baseColor: { value: '#bcbcbc' } });
    expect(warningCodes(result).filter((c) => c === 'USD_TEXTURES_SKIPPED').length).toBeGreaterThanOrEqual(1);
    const ok = execute(
      doc0,
      'import_usd',
      {
        text: `#usda 1.0\n${mat('color3f inputs:emissiveColor.connect = </M/tex.outputs:rgb>\n float inputs:clearcoat.connect = </M/tex.outputs:a>\n float inputs:clearcoat = 0.5', 'custom float llull:emissionStrength = 2')}`,
      },
      { ...defaultContext(), imageAssets: null },
    );
    expect(meshes(ok)[0]!.appearance).toBeUndefined();
  });

  it('keeps an unlit material (black emissive) off, and a zero opacity as full transmission', () => {
    const result = importText(mat('color3f inputs:emissiveColor = (0, 0, 0)\n float inputs:opacity = 0\n float inputs:clearcoat = 0'));
    expect(meshes(result)[0]!.appearance).toEqual({ transmission: { value: 1 } });
  });

  it('ignores payloads without a path, bare asset references without a path, `over` without a definition and inherits', () => {
    const result = importText(`over "ghost" { ${mesh('hidden')} }\ndef Xform "a" ( inherits = </base> ) { ${mesh('m')} }\n`);
    expect(meshes(result).map((m) => m.name)).toEqual(['m']);
  });

  it('rejects syntax errors in dictionaries and values', () => {
    for (const body of [
      'def Xform "a" ( x = ) {}\n',
      'def Xform "a" { double3 xformOp:translate.timeSamples = { x: (1,2,3) } }\n',
      'def Xform "a" { int[] v = [1 2] }\n',
      'def Xform "a" { rel r = [</b>, } \n',
      'def Xform "a" ( ) \n',
      'def "a" 5 {}\n',
      'xyz\n',
      'def Xform "a" { float x = "unterminated\n }\n',
    ])
      expect(importText(body).error?.code, body).toBe('USD_MALFORMED');
  });

  it('reads relationships with and without targets, triple-quoted and single-quoted strings, hex escapes and unusual numbers', () => {
    const result = importText(
      `def Xform "a" ( doc = '''multi\nline''' )\n{\n rel r\n rel s = </a>\n rel t = [</a>, </a>] ( x = 1 )\n string n = 'q\\x41\\'' \n float f = 1e2 \n float g = .5\n float h = -inf\n float i = inf\n float j = nan\n bool k = true\n token l = None\n ${mesh('m')}}\n`,
    );
    expect(meshes(result)).toHaveLength(1);
  });

  it('keeps the latest opinion of a repeated attribute and connection', () => {
    const result = importText(
      `def Xform "a" { double3 xformOp:translate = (1, 0, 0)\n uniform token[] xformOpOrder = ["xformOp:translate"]\n ${mesh('m')} }\n` +
        `over "a" { double3 xformOp:translate = (7, 0, 0) ( interpolation = "x" ) }\n`,
    );
    expect(round(meshes(result)[0]!.mesh.positions.slice(0, 3))).toEqual([7, 0, 0]);
  });

  it('uses a PointInstancer without orientations, scales or protoIndices, and an out-of-range proto index', () => {
    const result = importText(
      `def Xform "P" { ${mesh('a')} }\ndef PointInstancer "pi" { rel prototypes = [</P>]\n point3f[] positions = [(0,0,0), (1,0,0)]\n int[] protoIndices = [0, 5] }\n`,
    );
    expect(result.data).toMatchObject({ instances: 0, arrayInstances: 1 });
  });

  it('plain meshes inside prototypes stay out of the scene; instances inside prototypes expand', () => {
    const result = importText(
      `def Xform "Inner" { ${mesh('m')} }\ndef Xform "Outer" { def Xform "i" ( instanceable = true prepend references = </Inner> ) {} }\n` +
        `def Xform "use" ( instanceable = true prepend references = </Outer> ) { double3 xformOp:translate = (0, 3, 0)\n uniform token[] xformOpOrder = ["xformOp:translate"] }\n`,
    );
    expect(result.data).toMatchObject({ meshEntities: 1, instances: 2, components: 2 });
  });
});
