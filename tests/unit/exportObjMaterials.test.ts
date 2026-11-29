/** export_obj: MTL colours + Y-up frame (Blender / Maya / three.js convention), upAxis "z" keeps the document frame. */
import { describe, it, expect } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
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
