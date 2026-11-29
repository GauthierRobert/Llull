/** export_usd edge cases: names, escaping, lights, nested and missing prototypes, material bindings, unreadable textures (RV1 RV-M6). */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { NameScope, sanitizeName, usdAsset, usdNumber, usdString } from '@core/commands/exchange/usd/usdText';
import { type CadDocument, createEmptyDocument, DEFAULT_LAYER_ID, type Entity } from '@core/model/types';
import { apply } from '../../helpers/commandAssertions';
import { usdFixture } from '../../helpers/usdFixtures';

const base = { rotation: [0, 0, 0] as [number, number, number], layerId: DEFAULT_LAYER_ID, color: '#808080' };
const textOf = (doc: CadDocument, params: Record<string, unknown> = {}): string =>
  (execute(doc, 'export_usd', params).data as { text: string }).text;
const withEntities = (entities: Entity[], extra: Partial<CadDocument> = {}): CadDocument => ({
  ...createEmptyDocument(),
  entities: Object.fromEntries(entities.map((e) => [e.id, e])),
  order: entities.map((e) => e.id),
  ...extra,
});

describe('usda text helpers', () => {
  it('formats numbers and escapes strings, asset paths and names', () => {
    expect([usdNumber(0), usdNumber(-0), usdNumber(Number.NaN), usdNumber(1.5), usdNumber(1e-7)]).toEqual(['0', '0', '0', '1.5', '1e-7']);
    expect(usdString('a"b\\c\nd\re\tf\u0001g\u007fh é')).toBe('"a\\"b\\\\c\\nd\\re\\tf\\x01g\\x7fh é"');
    expect(usdAsset('a@b\nc.png')).toBe('@a_b_c.png@');
    expect(sanitizeName('Pièce 1/ü')).toBe('Pi_ce_1__');
    expect([sanitizeName(''), sanitizeName('9lives'), sanitizeName('ok_1')]).toEqual(['unnamed', '_9lives', 'ok_1']);
    const scope = new NameScope();
    expect([scope.take('a b'), scope.take('a b'), scope.take('a_b'), scope.take('a_b_2')]).toEqual(['a_b', 'a_b_2', 'a_b_3', 'a_b_2_2']);
  });
});

describe('export_usd: scene content', () => {
  it('names entities safely and uniquely, escapes the layer text', () => {
    const doc = withEntities([
      { ...base, id: 'a', kind: 'box', size: [1, 1, 1], position: [0, 0, 0], name: 'My "part" #1' },
      { ...base, id: 'b', kind: 'box', size: [1, 1, 1], position: [5, 0, 0], name: 'My "part" #1' },
      { ...base, id: 'c', kind: 'sphere', radius: 1, position: [0, 5, 0], name: '9 lives\n' },
    ]);
    const text = textOf(doc);
    expect(text).toContain('def Xform "My__part___1"');
    expect(text).toContain('def Xform "My__part___1_2"');
    expect(text).toContain('def Xform "_9_lives_"');
  });

  it('writes point, spot and area lights and an orthogonal camera pose', () => {
    const doc = withEntities([
      {
        ...base,
        id: 'p',
        kind: 'light',
        lightType: 'point',
        intensity: 10,
        lightColor: '#ffffff',
        radius: 0,
        castShadows: false,
        position: [1, 2, 3],
        name: 'P',
      },
      {
        ...base,
        id: 's',
        kind: 'light',
        lightType: 'spot',
        intensity: 10,
        lightColor: '#ff0000',
        radius: 1,
        coneAngle: 1,
        blend: 0.5,
        castShadows: true,
        position: [0, 0, 0],
        rotation: [0.5, 0, 0],
        name: 'S',
      },
      {
        ...base,
        id: 'a',
        kind: 'light',
        lightType: 'area',
        intensity: 10,
        lightColor: '#00ff00',
        radius: 0,
        castShadows: true,
        position: [0, 0, 0],
        name: 'A',
      },
      {
        ...base,
        id: 'c',
        kind: 'camera',
        focalLength: 50,
        sensorWidth: 36,
        sensorHeight: 24,
        focusDistance: 5,
        position: [0, 0, 9],
        name: 'C',
      },
    ]);
    const text = textOf(doc);
    expect(text).toContain('def SphereLight "P"');
    expect(text).toContain('bool treatAsPoint = true');
    expect(text).toContain('bool inputs:shadow:enable = false');
    expect(text).toContain('"ShapingAPI", "ShadowAPI"');
    expect(text).toContain('float inputs:shaping:cone:angle = 28.64788975654116');
    expect(text).toContain('def RectLight "A"');
    expect(text).toContain('float inputs:width = 1');
    expect(text).toContain('float fStop = 0');
    expect(execute(doc, 'export_usd', {}).data).toMatchObject({ lightCount: 3, cameraCount: 1, entityCount: 4 });
  });

  it('shares nested components, skips missing / empty / cyclic ones and binds instance materials', () => {
    const box = (id: string): Entity => ({ ...base, id, kind: 'box', size: [1, 1, 1], position: [0, 0, 0] });
    const instance = (id: string, componentId: string, extra: Partial<Entity> = {}): Entity =>
      ({ ...base, id, kind: 'instance', componentId, position: [0, 0, 0], ...extra }) as Entity;
    let doc = withEntities(
      [
        instance('i1', 'outer', { materialId: 'steel', name: 'Outer' } as Partial<Entity>),
        instance('i2', 'missing'),
        instance('i3', 'empty'),
        instance('i4', 'loop'),
      ],
      {
        components: {
          inner: { id: 'inner', name: 'Inner', entities: { b: box('b') }, order: ['b'] },
          outer: {
            id: 'outer',
            name: 'Outer',
            entities: {
              n: instance('n', 'inner'),
              x: instance('x', 'missing'),
              l: {
                ...base,
                id: 'l',
                kind: 'light',
                lightType: 'point',
                intensity: 1,
                lightColor: '#ffffff',
                radius: 0,
                castShadows: true,
                position: [0, 0, 0],
              },
            },
            order: ['n', 'x', 'l', 'gone'],
          },
          empty: { id: 'empty', name: 'Empty', entities: {}, order: [] },
          loop: { id: 'loop', name: 'Loop', entities: { s: instance('s', 'loop') }, order: ['s'] },
        },
      },
    );
    doc = apply(doc, 'create_material', { name: 'steel', density: 7850, densityUnit: 'kg/m^3', color: '#999999' });
    const result = execute(doc, 'export_usd', {});
    const text = (result.data as { text: string }).text;
    expect(result.data).toMatchObject({ prototypeCount: 2, instanceCount: 1, skippedEntities: 3, materialCount: 1 });
    expect(text.match(/def Xform "Inner"/g)).toHaveLength(1);
    expect(text).toContain('rel material:binding = </Root/Materials/steel>');
    expect(text.match(/instanceable = true/g)).toHaveLength(2);
  });

  it('exports the entity subset, ignores unknown ids, writes mesh uvs only when sized right', () => {
    const doc = withEntities([
      {
        ...base,
        id: 'm',
        kind: 'mesh',
        position: [0, 0, 0],
        mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2], uvs: [0, 0], normals: [0, 0, 1] },
      },
      { ...base, id: 'degenerate', kind: 'mesh', position: [0, 0, 0], mesh: { positions: [0, 0, 0], indices: [] } },
      { ...base, id: 'line', kind: 'line', start: [0, 0], end: [1, 1] } as unknown as Entity,
    ]);
    const result = execute(doc, 'export_usd', { entityIds: ['m', 'nope', 'degenerate', 'line'] });
    const text = (result.data as { text: string }).text;
    expect(text).not.toContain('primvars:st');
    expect(text).not.toContain('normal3f');
    expect(result.data).toMatchObject({ entityCount: 1, skippedEntities: 3 });
  });

  it('lists a usda texture without packing it, and keeps the factor when a usdz texture bytes are missing', () => {
    const { doc, ctx } = usdFixture();
    const usda = execute(doc, 'export_usd', {}, { ...ctx, imageAssets: null });
    const files = (usda.data as { textureFiles: Array<{ path: string }> }).textureFiles;
    expect(files).toHaveLength(2);
    expect(files.every((f) => f.path.startsWith('textures/'))).toBe(true);
    const usdz = execute(doc, 'export_usd', { format: 'usdz' }, { ...ctx, imageAssets: null });
    expect(usdz.summary).toContain('Warning');
  });
});
