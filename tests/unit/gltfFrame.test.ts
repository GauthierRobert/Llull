/** glTF 2.0 mandates +Y up and metres: export_gltf converts from llull Z-up document units, import_gltf is the exact inverse. */
import { describe, it, expect } from 'vitest';
import { execute } from '@core/commands/registry';
import { entityToTriangles } from '@core/geometry/entityTriangles';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { applied } from '../helpers/runFixtures';
import { triangleGltf } from '../helpers/gltfFixtures';

interface Gltf {
  nodes: Array<{ matrix?: number[] }>;
  accessors: Array<{ min?: number[]; max?: number[] }>;
}

/** The POSITION bounds of the first accessor of an export. */
function exportedBounds(doc: CadDocument, params: Record<string, unknown> = {}): { min: number[]; max: number[]; gltf: Gltf } {
  const text = (execute(doc, 'export_gltf', params).data as { text: string }).text;
  const gltf = JSON.parse(text) as Gltf;
  const accessor = gltf.accessors[0] ?? {};
  return { min: accessor.min ?? [], max: accessor.max ?? [], gltf };
}

const box = (units: 'mm' | 'm'): CadDocument => {
  const doc = units === 'mm' ? createEmptyDocument() : execute(createEmptyDocument(), 'set_units', { units: 'm' }).document;
  return applied(doc, 'add_box', { size: [2000, 1000, 500].map((v) => (units === 'mm' ? v : v / 1000)), position: [0, 0, 0] });
};

describe('export_gltf frame: +Y up, metres', () => {
  it('writes a millimetre Z-up box as a metre Y-up box (height on Y, depth on -Z)', () => {
    const { min, max } = exportedBounds(box('mm'));
    const extent = max.map((m, i) => m - (min[i] as number));
    expect(extent.map((v) => Math.round(v * 1000) / 1000)).toEqual([2, 0.5, 1]);
  });

  it('a metre document is written unscaled, still rotated to Y-up', () => {
    const { min, max } = exportedBounds(box('m'));
    expect(max.map((m, i) => Math.round((m - (min[i] as number)) * 1000) / 1000)).toEqual([2, 0.5, 1]);
  });

  it('converts a placed shared mesh through its node matrix (translation in metres, Y-up)', () => {
    let doc = createEmptyDocument();
    for (const x of [1000, 4000])
      doc = applied(doc, 'add_box', { size: [100, 100, 100], position: [x, 2000, 3000], rotation: [0, 0, 0.5] });
    const { gltf } = exportedBounds(doc);
    const translations = gltf.nodes.map((node) => (node.matrix ?? []).slice(12, 15));
    expect(translations).toEqual([
      [1, 3, -2],
      [4, 3, -2],
    ]);
  });
});

describe('import_gltf frame', () => {
  const importDefault = (json: Record<string, unknown>, extra: Record<string, unknown> = {}): CadDocument =>
    execute(createEmptyDocument(), 'import_gltf', { text: JSON.stringify(json), ...extra }).document;
  const vertices = (doc: CadDocument): (readonly number[])[] => entityToTriangles(doc.entities[doc.order[0] as string]!, doc).flat();

  it('reads a Y-up metre file upright in a millimetre document: file (0,1,0) -> (0,0,1000)', () => {
    const tip = vertices(importDefault(triangleGltf())).find((v) => v[2] !== 0);
    expect(tip).toEqual([0, 0, 1000]);
  });

  it('upAxis z keeps the orientation, scale overrides the unit factor', () => {
    const tip = vertices(importDefault(triangleGltf(), { upAxis: 'z', scale: 1 })).find((v) => v[1] !== 0);
    expect(tip).toEqual([0, 1, 0]);
  });

  it('round-trips export -> import in a document with other units', () => {
    const doc = applied(execute(createEmptyDocument(), 'set_units', { units: 'm' }).document, 'add_box', {
      size: [3, 1, 2],
      position: [5, 6, 7],
    });
    const data = execute(doc, 'export_gltf', { binary: true }).data as { base64: string };
    const back = execute(createEmptyDocument(), 'set_units', { units: 'm' }).document;
    const result = execute(back, 'import_gltf', { dataBase64: data.base64 });
    const original = entityToTriangles(doc.entities[doc.order[0] as string]!, doc).flat();
    const imported = vertices(result.document);
    const [a, b] = [original, imported].map((vs) =>
      [0, 1, 2].map((c) => [Math.min(...vs.map((v) => v[c]!)), Math.max(...vs.map((v) => v[c]!))]),
    );
    a!.flat().forEach((v, i) => expect(b!.flat()[i]).toBeCloseTo(v, 4));
  });
});
