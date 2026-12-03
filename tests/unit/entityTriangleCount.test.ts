import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { type CadDocument, type Entity, createEmptyDocument } from '@core/model/types';
import { entityToTriangles, entityTriangleCount } from '@core/geometry/entityTriangles';
import { solidTriangleCount } from '@core/geometry/solidTriangles';

function run(doc: CadDocument, name: string, params: Record<string, unknown>): CadDocument {
  const result = execute(doc, name, params);
  expect(result.affected.length, result.summary).toBeGreaterThan(0);
  return result.document;
}

function lastEntity(doc: CadDocument): Entity {
  return doc.entities[doc.order[doc.order.length - 1] as string] as Entity;
}

function everyKind(): CadDocument {
  let doc = createEmptyDocument();
  doc = run(doc, 'add_box', { size: [2, 3, 4] });
  doc = run(doc, 'add_cylinder', { radius: 1, height: 2, position: [5, 0, 0] });
  doc = run(doc, 'add_sphere', { radius: 1, position: [10, 0, 0] });
  doc = run(doc, 'add_cone', { radius: 1, height: 2, position: [15, 0, 0] });
  doc = run(doc, 'add_torus', { ringRadius: 2, tubeRadius: 0.5, position: [20, 0, 0] });
  doc = run(doc, 'add_wedge', { size: [1, 2, 3], position: [25, 0, 0] });
  doc = run(doc, 'add_pyramid', { baseWidth: 2, baseDepth: 2, height: 3, position: [30, 0, 0] });
  doc = run(doc, 'revolve_profile', {
    profile: [
      [1, 0],
      [2, 0],
      [2, 3],
      [1, 3],
    ],
    axis: 'z',
    position: [35, 0, 0],
  });
  doc = run(doc, 'extrude_profile', {
    profile: [
      [0, 0],
      [3, 0],
      [3, 1],
      [1, 1],
      [1, 3],
      [0, 3],
    ],
    depth: 2,
    position: [40, 0, 0],
  });
  return doc;
}

describe('entityTriangleCount', () => {
  it('equals the number of triangles of every solid kind, rotated or not', () => {
    let doc = everyKind();
    for (const id of [...doc.order]) doc = run(doc, 'rotate_entity', { id, delta: [0.3, 0.2, 0.7] });
    expect(Object.keys(doc.entities).length).toBeGreaterThanOrEqual(9);
    for (const entity of Object.values(doc.entities)) {
      expect(entityTriangleCount(entity, doc), entity.kind).toBe(entityToTriangles(entity, doc).length);
    }
  });

  it('counts an indexed mesh and a triangle soup from their data', () => {
    const base = lastEntity(run(createEmptyDocument(), 'add_box', { size: [1, 1, 1] }));
    const indexed = {
      ...base,
      kind: 'mesh',
      mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], indices: [0, 1, 2, 0, 1, 3, 0, 2, 3] },
    } as unknown as Entity;
    const soup = {
      ...base,
      kind: 'mesh',
      mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 2, 2, 2], indices: [] },
    } as unknown as Entity;
    const doc = createEmptyDocument();
    expect(entityTriangleCount(indexed, doc)).toBe(entityToTriangles(indexed, doc).length);
    expect(entityTriangleCount(indexed, doc)).toBe(3);
    expect(entityTriangleCount(soup, doc)).toBe(entityToTriangles(soup, doc).length);
    expect(entityTriangleCount(soup, doc)).toBe(2);
  });

  it('sums the children of an instance and is 0 for a missing component', () => {
    let doc = run(createEmptyDocument(), 'add_box', { size: [1, 1, 1] });
    doc = run(doc, 'add_cylinder', { radius: 1, height: 2, position: [3, 0, 0] });
    doc = run(doc, 'create_component', { entityIds: [...doc.order], name: 'pair' });
    const instance = lastEntity(doc);
    expect(instance.kind).toBe('instance');
    expect(entityTriangleCount(instance, doc)).toBe(entityToTriangles(instance, doc).length);
    expect(entityTriangleCount(instance, { components: {} })).toBe(0);
  });

  it('is 0 for a 2D shape and stable on a second call', () => {
    const doc = run(everyKind(), 'draw_rectangle', { width: 2, height: 1 });
    expect(entityTriangleCount(lastEntity(doc), doc)).toBe(0);
    const revolution = Object.values(doc.entities).find((entity) => entity.kind === 'revolution') as Entity;
    expect(solidTriangleCount(revolution)).toBe(solidTriangleCount(revolution));
  });
});
