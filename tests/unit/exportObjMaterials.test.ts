/** export_obj: MTL colours + Y-up frame (Blender / Maya / three.js convention), upAxis "z" keeps the document frame. */
import { describe, it, expect } from 'vitest';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { ExecutionContext } from '@core/commands/types';
import { createEmptyDocument, type CadDocument, type Entity } from '@core/model/types';
import { sha256Hex } from '@lib/sha256';
import { hdrBytes, jpegBytes, memoryImageAssets, pngBytes, toBase64 } from '../helpers/imageHeaderFixtures';
import { applied } from '../helpers/runFixtures';

interface ObjData {
  text: string;
  mtl: string;
  upAxis: string;
}

const twoColors = (): CadDocument => {
  let doc = applied(createEmptyDocument(), 'add_box', { size: [10, 20, 30], position: [0, 0, 0], color: '#ff0000' });
  doc = applied(doc, 'add_box', { size: [1, 1, 1], position: [50, 0, 0], color: '#00ff00' });
  doc = applied(doc, 'add_box', { size: [1, 1, 1], position: [60, 0, 0], color: '#FF0000' });
  return doc;
};
const exportObj = (params: Record<string, unknown> = {}): ObjData => execute(twoColors(), 'export_obj', params).data as ObjData;
const vertexSpan = (text: string, axis: number): number => {
  const values = text
    .split('\n')
    .filter((l) => l.startsWith('v '))
    .map((l) => Number(l.split(' ')[axis + 1]));
  return Math.max(...values) - Math.min(...values);
};

describe('export_obj materials', () => {
  it('writes one MTL material per distinct colour and a usemtl per object', () => {
    const { text, mtl } = exportObj({ mtlName: 'plant' });
    expect(text).toContain('mtllib plant.mtl');
    expect(text.split('\n').filter((l) => l.startsWith('usemtl '))).toEqual(['usemtl m_ff0000', 'usemtl m_00ff00', 'usemtl m_ff0000']);
    expect(mtl.match(/^newmtl /gm)).toHaveLength(2);
    expect(mtl).toContain('newmtl m_ff0000\nKa 0 0 0\nKd 1 0 0');
    expect(mtl).toContain('newmtl m_00ff00\nKa 0 0 0\nKd 0 1 0');
  });

  it('defaults the library name and keeps the units comment on the first line', () => {
    const { text } = exportObj();
    expect(text.split('\n')[0]).toBe('# llull OBJ export — units: mm');
    expect(text).toContain('mtllib materials.mtl');
  });
});

describe('export_obj up axis', () => {
  it('defaults to Y-up: the 30 mm document height ends up on the OBJ Y axis', () => {
    const { text, upAxis } = exportObj();
    expect(upAxis).toBe('y');
    expect([vertexSpan(text, 1) > 0 && vertexSpan(text, 1)]).toEqual([30]);
    expect(vertexSpan(text, 2)).toBeCloseTo(20, 6);
  });

  it('upAxis z keeps the raw document frame', () => {
    const { text } = exportObj({ upAxis: 'z' });
    expect(vertexSpan(text, 2)).toBe(30);
    expect(vertexSpan(text, 1)).toBe(20);
  });

  it('writes normals in the same frame: a +Z document facet normal becomes +Y', () => {
    const normals = exportObj()
      .text.split('\n')
      .filter((l) => l.startsWith('vn '));
    expect(normals).toContain('vn 0 1 0');
  });

  it('rejects an mtlName that could inject records', () => {
    const result = execute(twoColors(), 'export_obj', { mtlName: 'a b\nv 1 1 1' });
    expect(result.rejected ?? result.error).toBeDefined();
  });
});

describe('export_obj appearance materials (EN12)', () => {
  const ctxWith = (files: Record<string, Uint8Array>): ExecutionContext => ({
    ...defaultContext(),
    imageAssets: memoryImageAssets(files, sha256Hex),
  });
  const textured = (ctx: ExecutionContext): { doc: CadDocument; id: string } => {
    let doc = applied(createEmptyDocument(), 'add_box', { size: [10, 20, 30], color: '#ff0000' });
    const texture = execute(doc, 'import_texture', { name: 'albedo', base64: toBase64(pngBytes(8, 8)), colorSpace: 'srgb' }, ctx);
    doc = texture.document;
    const id = doc.order[0] as string;
    const entity = doc.entities[id] as Entity;
    const appearance = { baseColor: { texture: texture.affected[0] as string } };
    return { doc: { ...doc, entities: { ...doc.entities, [id]: { ...entity, appearance } as Entity } }, id };
  };

  it('uses the appearance base colour, then the material colour, then the entity colour for Kd', () => {
    let doc = applied(createEmptyDocument(), 'add_box', { size: [1, 1, 1], color: '#ff0000' });
    const id = doc.order[0] as string;
    const entity = doc.entities[id] as Entity;
    const tinted = {
      ...doc,
      entities: { ...doc.entities, [id]: { ...entity, appearance: { baseColor: { value: '#112233' } } } as Entity },
    };
    const { mtl, text } = execute(tinted, 'export_obj', {}).data as ObjData;
    expect(text).toContain('usemtl m_112233');
    expect(mtl).toContain('newmtl m_112233\nKa 0 0 0\nKd 0.0667 0.1333 0.2');
    doc = execute(doc, 'create_material', { name: 'steel', density: 7850, densityUnit: 'kg/m^3', color: '#00ff00' }).document;
    doc = execute(doc, 'assign_material', { entityIds: [id], materialName: 'steel' }).document;
    expect((execute(doc, 'export_obj', {}).data as ObjData).mtl).toContain('newmtl m_00ff00\nKa 0 0 0\nKd 0 1 0');
  });

  it('writes a base-colour texture as map_Kd + box-projected vt records and returns its file', () => {
    const files: Record<string, Uint8Array> = {};
    const ctx = ctxWith(files);
    const { doc } = textured(ctx);
    const result = execute(doc, 'export_obj', { mtlName: 'part' }, ctx);
    const data = result.data as ObjData & { textureFiles: Array<{ fileName: string; base64: string }> };
    expect(data.textureFiles).toHaveLength(1);
    const file = data.textureFiles[0] as { fileName: string; base64: string };
    expect(file.fileName).toMatch(/^part_[0-9a-f]{12}\.png$/);
    expect(file.base64).toBe(toBase64(pngBytes(8, 8)));
    expect(data.mtl).toContain(`map_Kd ${file.fileName}`);
    expect(data.mtl).toMatch(/newmtl m_ff0000_[0-9a-f]{8}/);
    const lines = data.text.split('\n');
    expect(lines.filter((l) => l.startsWith('vt '))).toHaveLength(36);
    expect(lines.find((l) => l.startsWith('f '))).toMatch(/^f 1\/1\/1 2\/2\/1 3\/3\/1$/);
    expect(result.summary).toContain('1 texture file(s)');
  });

  it('keeps the colour and warns when the texture bytes are not on this host', () => {
    const ctx = ctxWith({});
    const { doc } = textured(ctx);
    const result = execute(doc, 'export_obj', {}, { ...ctx, imageAssets: memoryImageAssets({}, sha256Hex) });
    const data = result.data as ObjData & { textureFiles?: unknown; warnings: string[] };
    expect(data.textureFiles).toBeUndefined();
    expect(data.mtl).not.toContain('map_Kd');
    expect(data.text).not.toContain('\nvt ');
    expect(data.warnings[0]).toContain('not in the image asset store');
  });

  it('projects vt in the entity frame: moving or rotating the body does not move its texture', () => {
    const ctx = ctxWith({});
    const vts = (position: [number, number, number], rotation: [number, number, number] = [0, 0, 0]): number[][] => {
      let doc = applied(createEmptyDocument(), 'add_box', { size: [10, 20, 30], position, rotation });
      const texture = execute(doc, 'import_texture', { name: 'a', base64: toBase64(pngBytes(8, 8)), colorSpace: 'srgb' }, ctx);
      doc = texture.document;
      const id = doc.order[0] as string;
      const appearance = { baseColor: { texture: texture.affected[0] as string } };
      doc = { ...doc, entities: { ...doc.entities, [id]: { ...(doc.entities[id] as Entity), appearance } as Entity } };
      const text = (execute(doc, 'export_obj', {}, ctx).data as ObjData).text;
      return text
        .split('\n')
        .filter((l) => l.startsWith('vt '))
        .map((l) => l.split(' ').slice(1).map(Number));
    };
    const origin = vts([0, 0, 0]);
    expect(vts([500, -300, 70])).toEqual(origin);
    const rotated = vts([500, -300, 70], [0.3, 0.2, 0.1]);
    expect(rotated).toHaveLength(origin.length);
    rotated.forEach((uv, i) => uv.forEach((value, k) => expect(value).toBeCloseTo((origin[i] as number[])[k] as number, 6)));
  });

  it('writes jpeg textures as .jpg, skips HDR and dangling texture ids, and falls back to grey for a malformed colour', () => {
    const ctx = ctxWith({});
    let doc = applied(createEmptyDocument(), 'add_box', { size: [1, 1, 1], rotation: [0.3, 0.2, 0.1] });
    const jpg = execute(doc, 'import_texture', { name: 'j', base64: toBase64(jpegBytes(8, 8)), colorSpace: 'srgb' }, ctx);
    const hdr = execute(jpg.document, 'import_texture', { name: 'h', base64: toBase64(hdrBytes(16, 8)) }, ctx);
    doc = hdr.document;
    const id = doc.order[0] as string;
    const exportWith = (appearance: Entity['appearance'], color = '#ff0000'): ObjData & { textureFiles?: Array<{ fileName: string }> } => {
      const entity = { ...(doc.entities[id] as Entity), appearance, color } as Entity;
      return execute({ ...doc, entities: { ...doc.entities, [id]: entity } }, 'export_obj', {}, ctx).data as ObjData & {
        textureFiles?: Array<{ fileName: string }>;
      };
    };
    expect(exportWith({ baseColor: { texture: jpg.affected[0] as string } }).textureFiles?.[0]?.fileName).toMatch(/\.jpg$/);
    expect(exportWith({ baseColor: { texture: hdr.affected[0] as string } }).textureFiles).toBeUndefined();
    expect(exportWith({ baseColor: { texture: 'nope' } }).mtl).not.toContain('map_Kd');
    expect(exportWith(undefined, 'not-a-colour').mtl).toContain('newmtl m_9aa5b1');
  });
});
