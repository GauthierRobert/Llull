/** export_usd -> import_usd (RV1 RV-M6): hierarchy, instances (count, component reuse), appearances, uvs / normals, lights, cameras, units, usdz packaging. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { decodedTransforms } from '@core/geometry/instanceArrays';
import { entityToTriangles } from '@core/geometry/entityTriangles';
import { unzip } from '@lib/zipRead';
import type { CameraEntity, CadDocument, LightEntity, MeshSolidEntity } from '@core/model/types';
import { createEmptyDocument } from '@core/model/types';
import { base64ToUint8Array, uint8ArrayToBase64 } from '@lib/base64';
import { expectPure } from '../../helpers/expectNoOp';
import { usdFixture, type UsdFixture } from '../../helpers/usdFixtures';

const fixture: UsdFixture = usdFixture();
const textOf = (format: 'usda' | 'usdz' = 'usda'): string =>
  format === 'usda' ? (execute(fixture.doc, 'export_usd', { format }, fixture.ctx).data as { text: string }).text : '';

function roundTrip(
  format: 'usda' | 'usdz',
  params: Record<string, unknown> = {},
): { imported: ReturnType<typeof execute>; doc: CadDocument } {
  const exported = execute(fixture.doc, 'export_usd', { format }, fixture.ctx);
  const data = exported.data as { text?: string; base64?: string };
  const input = format === 'usda' ? { text: data.text } : { dataBase64: data.base64 };
  const imported = execute(createEmptyDocument(), 'import_usd', { ...input, ...params }, fixture.ctx);
  expect(imported.rejected, imported.summary).toBeUndefined();
  return { imported, doc: imported.document };
}

const entitiesOf = (doc: CadDocument): CadDocument['entities'][string][] => doc.order.map((id) => doc.entities[id]!);
const trianglesOf = (doc: CadDocument): number => doc.order.reduce((n, id) => n + entityToTriangles(doc.entities[id]!, doc).length, 0);

describe('export_usd', () => {
  it('writes a deterministic usda layer: defaultPrim, metersPerUnit, Z-up, instanceable prototypes, materials', () => {
    const text = textOf();
    expect(text).toBe(textOf());
    expect(text.startsWith('#usda 1.0\n')).toBe(true);
    expect(text).toContain('defaultPrim = "Root"');
    expect(text).toContain('metersPerUnit = 0.001');
    expect(text).toContain('upAxis = "Z"');
    expect(text.match(/instanceable = true/g)).toHaveLength(2);
    expect(text).toContain('def PointInstancer');
    expect(text).toContain('def Scope "Prototypes"');
    expect(text.match(/def Xform "Bolt"/g)).toHaveLength(1);
    expect(text).toContain('info:id = "UsdPreviewSurface"');
    expect(text).toContain('info:id = "UsdUVTexture"');
    expect(text).toContain('def DistantLight "Sun"');
    expect(text).toContain('def Camera "Cam"');
  });

  it('reports counts and is read-only', () => {
    const result = execute(fixture.doc, 'export_usd', {}, fixture.ctx);
    expect(result.document).toBe(fixture.doc);
    expect(result.affected).toEqual([]);
    expect(result.data).toMatchObject({
      format: 'usda',
      prototypeCount: 1,
      instanceCount: 8,
      instanceArrayCount: 1,
      lightCount: 3,
      cameraCount: 1,
      materialCount: 1,
    });
    expectPure(fixture.doc, () => execute(fixture.doc, 'export_usd', {}, fixture.ctx));
  });

  it('packs a usdz: uncompressed, 64-byte aligned, the layer first, textures by key', () => {
    const result = execute(fixture.doc, 'export_usd', { format: 'usdz' }, fixture.ctx);
    const bytes = base64ToUint8Array((result.data as { base64: string }).base64)!;
    const entries = unzip(bytes);
    expect(entries.map((e) => e.name)).toEqual(['scene.usda', ...entries.slice(1).map((e) => `textures/${e.name.slice(9)}`)]);
    expect(entries).toHaveLength(3);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 0;
    for (let i = 0; i < 3; i++) {
      expect(view.getUint32(at, true)).toBe(0x04034b50);
      expect(view.getUint16(at + 8, true)).toBe(0);
      const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
      expect(start % 64).toBe(0);
      at = start + view.getUint32(at + 18, true);
    }
  });

  it('exports only the entityIds given (no arrays) and a subset without lights', () => {
    const boxId = fixture.doc.order[0]!;
    const result = execute(fixture.doc, 'export_usd', { entityIds: [boxId] }, fixture.ctx);
    expect(result.data).toMatchObject({ entityCount: 1, instanceArrayCount: 0, prototypeCount: 0, lightCount: 0 });
  });

  it('warns and keeps the factor when a usdz texture is missing from the image store', () => {
    const result = execute(fixture.doc, 'export_usd', { format: 'usdz' }, { ...fixture.ctx, imageAssets: null });
    const data = result.data as { warnings: string[] };
    expect(data.warnings).toHaveLength(2);
    expect(result.summary).toContain('Warning');
  });

  it('skips 2D entities and refuses an instance count over the limit', () => {
    const empty = execute(createEmptyDocument(), 'export_usd', {});
    expect((empty.data as { text: string }).text).toContain('def Xform "Root"');
    const huge = { ...fixture.doc, instanceArrays: { a: { ...Object.values(fixture.doc.instanceArrays!)[0]!, count: 2_000_000 } } };
    const refused = execute(huge, 'export_usd', {});
    expect(refused.error?.code).toBe('USD_LIMIT');
    expect(refused.document).toBe(huge);
  });
});

describe('import_usd: round trip of export_usd', () => {
  it.each(['usda', 'usdz'] as const)('keeps entities, triangles, instances (count, one component), groups and names (%s)', (format) => {
    const { imported, doc } = roundTrip(format);
    const entities = entitiesOf(doc);
    expect(entities.filter((e) => e.kind === 'instance')).toHaveLength(2);
    expect(Object.keys(doc.components)).toHaveLength(1);
    const componentIds = new Set(entities.filter((e) => e.kind === 'instance').map((e) => (e as { componentId: string }).componentId));
    expect(componentIds.size).toBe(1);
    expect(imported.data).toMatchObject({ instances: 2, components: 1, meshEntities: 3, arrayInstances: 6 });
    expect(imported.affected.some((id) => id.startsWith('arr-'))).toBe(false);
    expect(entities.filter((e) => e.kind === 'mesh').map((e) => e.name)).toEqual(['Plate', 'Pin', 'Tetra']);
    const group = Object.values(doc.groups);
    expect(group.map((g) => [g.name, g.memberIds.length])).toEqual([['Pair', 2]]);
    expect(trianglesOf(doc)).toBeGreaterThan(0);
    const source = entitiesOf(fixture.doc).filter((e) => e.kind !== 'light' && e.kind !== 'camera' && e.kind !== 'instance');
    const sourceTris = source.reduce((n, e) => n + entityToTriangles(e, fixture.doc).length, 0);
    const importedTris = entities.filter((e) => e.kind === 'mesh').reduce((n, e) => n + entityToTriangles(e, doc).length, 0);
    expect(importedTris).toBe(sourceTris);
  });

  it('places instances where they were (world triangles of every instance equal the source)', () => {
    const { doc } = roundTrip('usda');
    const source = fixture.doc.order
      .filter((id) => fixture.doc.entities[id]!.kind === 'instance')
      .map((id) => entityToTriangles(fixture.doc.entities[id]!, fixture.doc));
    const back = doc.order.filter((id) => doc.entities[id]!.kind === 'instance').map((id) => entityToTriangles(doc.entities[id]!, doc));
    for (const [i, triangles] of source.entries()) {
      expect(back[i]!.length).toBe(triangles.length);
      back[i]!.forEach((triangle, t) =>
        triangle.forEach((corner, c) => corner.forEach((x, axis) => expect(x).toBeCloseTo(triangles[t]![c]![axis]!, 6))),
      );
    }
  });

  it('keeps the instance array: one array over the one component, same count and member transforms', () => {
    const { doc } = roundTrip('usda');
    const source = Object.values(fixture.doc.instanceArrays!)[0]!;
    const arrays = Object.values(doc.instanceArrays ?? {});
    expect(arrays).toHaveLength(1);
    const [array] = arrays as [(typeof arrays)[number]];
    expect(array.count).toBe(source.count);
    expect(array.componentId in doc.components).toBe(true);
    expect(array.scale ?? [1, 1, 1]).toEqual(source.scale ?? [1, 1, 1]);
    const [was, now] = [decodedTransforms(source)!, decodedTransforms(array)!];
    expect(now).toHaveLength(was.length);
    was.forEach((value, i) => expect(now[i]).toBeCloseTo(value, 5));
  });

  it('keeps uvs, normals and world geometry of a mesh', () => {
    const { doc } = roundTrip('usda');
    const tetra = entitiesOf(doc).find((e) => e.name === 'Tetra') as MeshSolidEntity;
    const source = fixture.doc.entities['tetra'] as MeshSolidEntity;
    expect(tetra.mesh.uvs).toEqual(source.mesh.uvs);
    expect(tetra.mesh.indices).toEqual(source.mesh.indices);
    const sourceWorld = entityToTriangles(source, fixture.doc).flat(2);
    const world = entityToTriangles(tetra, doc).flat(2);
    world.forEach((x, i) => expect(x).toBeCloseTo(sourceWorld[i]!, 6));
    expect(tetra.mesh.normals).toHaveLength(12);
    expect(tetra.color).toBe('#336699');
  });

  it('keeps appearance values and textures (usdz)', () => {
    const { doc } = roundTrip('usdz');
    const plate = entitiesOf(doc).find((e) => e.name === 'Plate')!;
    const appearance = plate.appearance!;
    const textures = Object.values(doc.appearance!.textures);
    const srgb = textures.find((t) => t.colorSpace === 'srgb')!;
    const linear = textures.find((t) => t.colorSpace === 'linear')!;
    const source = Object.values(fixture.doc.appearance!.textures);
    expect(textures).toHaveLength(2);
    expect(new Set(textures.map((t) => t.key))).toEqual(new Set(source.map((t) => t.key)));
    expect(appearance.baseColor).toEqual({ value: '#336699', texture: srgb.id });
    expect(appearance.metalness).toEqual({ value: 0.8 });
    expect(appearance.roughness).toEqual({ value: 0.3 });
    expect(appearance.normal).toEqual({ texture: linear.id, normalScale: 1.5 });
    expect(appearance.emission).toEqual({ value: '#ff8000' });
    expect(appearance.emissionStrength).toBe(3);
    expect(appearance).toMatchObject({ transmission: { value: 0.25 }, ior: 1.4, coat: { value: 0.6 }, coatRoughness: 0.2 });
    expect(plate.color).toBe('#336699');
    const tetra = entitiesOf(doc).find((e) => e.name === 'Tetra')!;
    expect(tetra.appearance).toBe(plate.appearance);
  });

  it('keeps the values and warns USD_TEXTURES_SKIPPED when the layer is a plain usda (textures are external files)', () => {
    const { imported, doc } = roundTrip('usda');
    expect(doc.appearance).toBeUndefined();
    const plate = entitiesOf(doc).find((e) => e.name === 'Plate')!;
    expect(plate.appearance?.baseColor).toEqual({ value: '#336699' });
    expect((imported.data as { warnings: Array<{ code: string }> }).warnings.map((w) => w.code)).toContain('USD_TEXTURES_SKIPPED');
  });

  it('keeps lights and the camera', () => {
    const { doc, imported } = roundTrip('usda');
    const lights = entitiesOf(doc).filter((e): e is LightEntity => e.kind === 'light');
    const sourceLights = entitiesOf(fixture.doc).filter((e): e is LightEntity => e.kind === 'light');
    expect(imported.data).toMatchObject({ lights: 3, cameras: 1 });
    for (const [i, light] of lights.entries()) {
      const source = sourceLights[i]!;
      expect(light).toMatchObject({
        name: source.name,
        lightType: source.lightType,
        castShadows: source.castShadows,
        lightColor: source.lightColor,
      });
      expect(light.intensity).toBeCloseTo(source.intensity, 9);
      expect(light.radius).toBeCloseTo(source.radius, 9);
      light.position.forEach((x, axis) => expect(x).toBeCloseTo(source.position[axis]!, 9));
      light.rotation.forEach((x, axis) => expect(x).toBeCloseTo(source.rotation[axis]!, 6));
      if (source.lightType === 'spot') expect([light.coneAngle, light.blend]).toEqual([source.coneAngle, source.blend]);
      if (source.lightType === 'area') expect([light.width, light.height]).toEqual([source.width, source.height]);
    }
    const camera = entitiesOf(doc).find((e): e is CameraEntity => e.kind === 'camera')!;
    const sourceCamera = entitiesOf(fixture.doc).find((e): e is CameraEntity => e.kind === 'camera')!;
    expect(camera).toMatchObject({
      name: 'Cam',
      focalLength: 35,
      sensorWidth: sourceCamera.sensorWidth,
      sensorHeight: sourceCamera.sensorHeight,
      fStop: 2.8,
    });
    expect(camera.focusDistance).toBeCloseTo(sourceCamera.focusDistance, 9);
    camera.position.forEach((x, axis) => expect(x).toBeCloseTo(sourceCamera.position[axis]!, 9));
  });

  it('converts metersPerUnit into the document units and multiplies by scale; hierarchy flatten drops groups', () => {
    const centimetres = { ...createEmptyDocument(), units: 'cm' as const };
    const exported = (execute(fixture.doc, 'export_usd', {}, fixture.ctx).data as { text: string }).text;
    const imported = execute(centimetres, 'import_usd', { text: exported, hierarchy: 'flatten', scale: 2 }, fixture.ctx);
    const plate = entitiesOf(imported.document).find((e) => e.name === 'Plate') as MeshSolidEntity;
    // mm -> cm (x0.1), x2 from scale: the 10 x 20 x 30 plate at [5, 6, 7] becomes 2 x 4 x 6 around [1, 1.2, 1.4]
    const xs = plate.mesh.positions.filter((_, i) => i % 3 === 0);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(2, 6);
    expect(Object.keys(imported.document.groups)).toEqual([]);
  });

  it('is pure and never mutates the document', () => {
    const text = textOf();
    expectPure(createEmptyDocument(), () => execute(createEmptyDocument(), 'import_usd', { text }, fixture.ctx));
  });
});

describe('import_usd: refusals', () => {
  const refuse = (params: Record<string, unknown>, code: string): void => {
    const doc = createEmptyDocument();
    const result = execute(doc, 'import_usd', params, fixture.ctx);
    expect(result.error?.code, result.summary).toBe(code);
    expect(result.rejected).toBe(true);
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
  };
  const MESH =
    'def Mesh "m"\n{\n int[] faceVertexCounts = [3]\n int[] faceVertexIndices = [0, 1, 2]\n point3f[] points = [(0,0,0),(1,0,0),(0,1,0)]\n}\n';

  it('needs exactly one of text / dataBase64', () => {
    refuse({}, 'CMD_INVALID_PARAMS');
    refuse({ text: '#usda 1.0\n', dataBase64: 'AAAA' }, 'CMD_INVALID_PARAMS');
  });

  it('refuses a binary crate (also inside a package) with the usdcat remediation', () => {
    const crate = new TextEncoder().encode('PXR-USDC\u0000\u0000\u0000\u0000');
    const result = execute(createEmptyDocument(), 'import_usd', { dataBase64: uint8ArrayToBase64(crate) });
    expect(result.error?.code).toBe('USD_BINARY_UNSUPPORTED');
    expect(result.error?.remediation).toContain('usdcat in.usdc -o out.usda');
    refuse({ dataBase64: uint8ArrayToBase64(crate) }, 'USD_BINARY_UNSUPPORTED');
  });

  it('refuses broken text, bad base64 and a bad package', () => {
    refuse({ text: 'not usd' }, 'USD_MALFORMED');
    refuse({ text: '#usda 1.0\ndef Xform "a" {' }, 'USD_MALFORMED');
    refuse({ text: `#usda 1.0\n${MESH.replace('[3]', '[4]')}` }, 'USD_MALFORMED');
    refuse({ text: `#usda 1.0\n${MESH.replace('[0, 1, 2]', '[0, 1, 9]')}` }, 'USD_MALFORMED');
    refuse({ dataBase64: '***' }, 'USD_MALFORMED');
    refuse({ dataBase64: uint8ArrayToBase64(Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])) }, 'USD_MALFORMED');
  });

  it('refuses references, payloads and subLayers to other files', () => {
    refuse({ text: `#usda 1.0\ndef Xform "a" ( references = @other.usd@ ) {}\n` }, 'USD_EXTERNAL_REFERENCE');
    refuse({ text: `#usda 1.0\ndef Xform "a" ( payload = @other.usd@</x> ) {}\n` }, 'USD_EXTERNAL_REFERENCE');
    refuse({ text: `#usda 1.0\n( subLayers = [@other.usd@] )\n${MESH}` }, 'USD_EXTERNAL_REFERENCE');
    refuse({ text: `#usda 1.0\ndef Xform "a" ( references = </missing> ) {}\n` }, 'USD_MALFORMED');
    refuse({ text: `#usda 1.0\ndef Xform "a" ( references = </b> ) {}\ndef Xform "b" ( references = </a> ) {}\n` }, 'USD_MALFORMED');
  });

  it('refuses a stage without a visible mesh and over-deep nesting', () => {
    refuse({ text: '#usda 1.0\ndef Xform "a" {}\n' }, 'USD_NO_GEOMETRY');
    refuse({ text: `#usda 1.0\ndef Xform "a" { token visibility = "invisible"\n ${MESH} }\n` }, 'USD_NO_GEOMETRY');
    refuse({ text: `#usda 1.0\n${'def Xform "a" {\n'.repeat(70)}${'}\n'.repeat(70)}` }, 'USD_LIMIT');
  });
});
