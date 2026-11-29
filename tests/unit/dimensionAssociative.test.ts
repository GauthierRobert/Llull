import { describe, it, expect } from 'vitest';
import { createEmptyDocument, type CadDocument, type DimensionEntity, type Entity, type PolylineEntity } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { serializeDocument, deserializeDocument } from '@core/commands/persistence/serialization';
import { dimensionDrawing } from '@core/geometry/dimensionAnnotation';
import { dimensionHealth, resolveDimensionTargets } from '@core/geometry/dimensionRefs';
import { dimensionText } from '@core/geometry/dimensionAnnotation';
import { expectNoOp, expectPure } from '../helpers/expectNoOp';
import { xy } from '../helpers/xy';

const first = (result: { affected: readonly string[] }): string => result.affected[0]!;

interface Scene {
  doc: CadDocument;
  poly: string;
  rect: string;
  circle: string;
}

function scene(): Scene {
  let doc = createEmptyDocument();
  const run = (command: string, params: object): string => {
    const result = execute(doc, command, params);
    doc = result.document;
    return first(result);
  };
  const poly = run('draw_polyline', { points: xy(0, 0, 40, 0, 40, 30) });
  const rect = run('draw_rectangle', { width: 20, height: 10, position: [100, 0, 0] });
  const circle = run('draw_arc', { center: [60, 60], radius: 5 });
  return { doc, poly, rect, circle };
}

const dimensionOf = (doc: CadDocument, id: string): DimensionEntity => doc.entities[id] as DimensionEntity;
const sourcesOf = (doc: CadDocument, d: DimensionEntity): Array<Entity | undefined> => d.entityIds.map((id) => doc.entities[id]);
const valueOf = (doc: CadDocument, id: string): number | null => {
  const d = dimensionOf(doc, id);
  return dimensionDrawing(d.dimensionKind, resolveDimensionTargets(sourcesOf(doc, d), d), d.offset ?? 5)?.value ?? null;
};
const edit = (doc: CadDocument, id: string, patch: object): CadDocument => ({
  ...doc,
  entities: { ...doc.entities, [id]: { ...doc.entities[id]!, ...patch } as Entity },
});

describe('associative dimensions (EN5)', () => {
  const { doc, poly, rect, circle } = scene();
  const aligned = (): string => {
    const result = execute(doc, 'add_dimension', {
      dimensionKind: 'aligned',
      refs: [
        { entityId: poly, feature: 'vertex', index: 0 },
        { entityId: poly, feature: 'vertex', index: 2 },
      ],
    });
    return first(result);
  };

  it('stores refs + anchors and measures vertex to vertex', () => {
    const result = execute(doc, 'add_dimension', {
      dimensionKind: 'aligned',
      refs: [
        { entityId: poly, feature: 'vertex', index: 0 },
        { entityId: poly, feature: 'vertex', index: 2 },
      ],
      precision: 1,
    });
    const dimension = dimensionOf(result.document, first(result));
    expect(dimension.entityIds).toEqual([poly, poly]);
    expect(dimension.refs).toHaveLength(2);
    expect(dimension.anchors).toEqual([
      { shape: 'point', at: [0, 0, 0] },
      { shape: 'point', at: [40, 30, 0] },
    ]);
    expect(result.summary).toContain('50.0 mm');
    expect(result.summary).toContain('associative to vertex 0');
    expect(result.document.order.at(-1)).toBe(dimension.id);
  });

  it('follows a vertex edit, a move, a rotation and a scale', () => {
    const made = execute(doc, 'add_dimension', {
      dimensionKind: 'aligned',
      refs: [
        { entityId: poly, feature: 'vertex', index: 0 },
        { entityId: poly, feature: 'vertex', index: 2 },
      ],
    });
    const id = first(made);
    expect(valueOf(made.document, id)).toBeCloseTo(50);
    const moved = execute(made.document, 'move_entities', { ids: [poly], delta: [10, 5, 0] });
    expect(valueOf(moved.document, id)).toBeCloseTo(50);
    expect(dimensionOf(moved.document, id)).toEqual(dimensionOf(made.document, id));
    const scaled = execute(made.document, 'scale_entity', { id: poly, factor: 2 });
    expect(valueOf(scaled.document, id)).toBeCloseTo(100);
    const turned = execute(made.document, 'rotate_entity', { id: poly, rotation: [0, 0, Math.PI / 2] });
    expect(valueOf(turned.document, id)).toBeCloseTo(50);
    const vertexEdited = edit(made.document, poly, { points: [...xy(0, 0, 40, 0, 40, 60)] } satisfies Partial<PolylineEntity>);
    expect(valueOf(vertexEdited, id)).toBeCloseTo(Math.hypot(40, 60));
    expect(dimensionHealth(dimensionOf(vertexEdited, id), sourcesOf(vertexEdited, dimensionOf(vertexEdited, id))).associative).toBe('live');
  });

  it('linear follows rectangle corners; the label and the text come from the evaluated value', () => {
    const made = execute(doc, 'add_dimension', {
      dimensionKind: 'linear',
      refs: [
        { entityId: rect, feature: 'vertex', index: 0 },
        { entityId: rect, feature: 'vertex', index: 1 },
      ],
      label: '<> TYP',
      precision: 0,
    });
    const id = first(made);
    expect(valueOf(made.document, id)).toBeCloseTo(20);
    const wider = edit(made.document, rect, { width: 35 });
    expect(valueOf(wider, id)).toBeCloseTo(35);
    expect(dimensionText(dimensionOf(wider, id), 35, 2)).toBe('35 TYP');
  });

  it('radial / diameter follow a circle edge; angular follows polyline edges; endpoints and centres work', () => {
    const radial = execute(doc, 'add_dimension', { dimensionKind: 'radial', refs: [{ entityId: circle, feature: 'edge' }] });
    expect(valueOf(execute(radial.document, 'scale_entity', { id: circle, factor: 3 }).document, first(radial))).toBeCloseTo(15);
    const angular = execute(doc, 'add_dimension', {
      dimensionKind: 'angular',
      refs: [
        { entityId: poly, feature: 'edge', index: 0 },
        { entityId: poly, feature: 'edge', index: 1 },
      ],
    });
    expect(valueOf(angular.document, first(angular))).toBeCloseTo(90);
    const ends = execute(doc, 'add_dimension', {
      dimensionKind: 'aligned',
      refs: [
        { entityId: poly, feature: 'start' },
        { entityId: circle, feature: 'center' },
      ],
    });
    expect(valueOf(ends.document, first(ends))).toBeCloseTo(Math.hypot(60, 60));
    const arc = execute(doc, 'draw_arc', { center: [0, 0], radius: 10, startAngle: 0, endAngle: Math.PI / 2 });
    const arcEnd = execute(arc.document, 'add_dimension', {
      dimensionKind: 'aligned',
      refs: [
        { entityId: first(arc), feature: 'start' },
        { entityId: first(arc), feature: 'end' },
      ],
    });
    expect(valueOf(arcEnd.document, first(arcEnd))).toBeCloseTo(Math.hypot(10, 10));
  });

  it('a deleted reference keeps the last points and is reported broken; dissociate keeps them as fixed points', () => {
    const made = execute(doc, 'add_dimension', {
      dimensionKind: 'aligned',
      refs: [
        { entityId: poly, feature: 'vertex', index: 0 },
        { entityId: poly, feature: 'vertex', index: 2 },
      ],
    });
    const id = first(made);
    const gone = execute(made.document, 'delete_entities', { ids: [poly] }).document;
    expect(valueOf(gone, id)).toBeCloseTo(50);
    const check = execute(gone, 'check_dimensions', {});
    expect(check.summary).toContain('1 broken');
    expect(check.summary).toContain('does not exist');
    expect((check.data as { broken: string[] }).broken).toEqual([id]);
    const free = execute(gone, 'dissociate_dimension', { id });
    expect(dimensionOf(free.document, id).entityIds).toEqual([]);
    expect(valueOf(free.document, id)).toBeCloseTo(50);
    expect(
      (execute(free.document, 'check_dimensions', {}).data as { dimensions: Array<{ associative: string }> }).dimensions[0]?.associative,
    ).toBe('free');
    const survives = deserializeDocument(serializeDocument(free.document));
    expect(valueOf(survives, id)).toBeCloseTo(50);
    const relinked = execute(gone, 'associate_dimension', {
      id,
      refs: [
        { entityId: rect, feature: 'vertex', index: 0 },
        { entityId: rect, feature: 'vertex', index: 2 },
      ],
    });
    expect(valueOf(relinked.document, id)).toBeCloseTo(Math.hypot(20, 10));
    expect(execute(relinked.document, 'check_dimensions', { ids: [id] }).summary).toContain('1 live');
  });

  it('a vertex index that no longer exists, or a changed kind, breaks the dimension without throwing', () => {
    const id = aligned();
    const made = execute(doc, 'add_dimension', {
      dimensionKind: 'aligned',
      refs: [
        { entityId: poly, feature: 'vertex', index: 0 },
        { entityId: poly, feature: 'vertex', index: 2 },
      ],
    }).document;
    const shorter = edit(made, poly, { points: [...xy(0, 0, 40, 0)] });
    const dimension = Object.values(shorter.entities).find((e): e is DimensionEntity => e.kind === 'dimension')!;
    expect(dimensionHealth(dimension, sourcesOf(shorter, dimension)).problems[0]).toContain('has no vertex 2');
    expect(valueOf(shorter, dimension.id)).toBeCloseTo(50);
    const retyped = edit(made, poly, { kind: 'point' });
    expect(dimensionHealth(dimension, sourcesOf(retyped, dimension)).associative).toBe('broken');
    expect(id).toMatch(/^dim-/);
  });

  it('legacy whole-entity dimensions keep working and report dangling references', () => {
    const lines = execute(execute(doc, 'draw_polyline', { points: xy(0, 0, 10, 0) }).document, 'draw_polyline', {
      points: xy(0, 5, 10, 5),
    });
    const [a, b] = Object.values(lines.document.entities)
      .filter((e) => e.kind === 'line')
      .map((e) => e.id);
    const made = execute(lines.document, 'add_dimension', { dimensionKind: 'linear', entityIds: [a, b] });
    expect(dimensionOf(made.document, first(made)).refs).toBeUndefined();
    const gone = execute(made.document, 'delete_entities', { ids: [a!] }).document;
    expect(valueOf(gone, first(made))).toBeNull();
    expect(execute(gone, 'check_dimensions', {}).summary).toContain('1 broken');
  });

  it('is pure and replays with the same ids', () => {
    expectPure(doc, () => execute(doc, 'add_dimension', { dimensionKind: 'radial', refs: [{ entityId: circle, feature: 'edge' }] }));
    const a = execute(doc, 'add_dimension', { dimensionKind: 'radial', refs: [{ entityId: circle, feature: 'edge' }] });
    const b = execute(doc, 'add_dimension', { dimensionKind: 'radial', refs: [{ entityId: circle, feature: 'edge' }] });
    expect(first(a)).toBe(first(b));
    expectPure(a.document, () => execute(a.document, 'dissociate_dimension', { id: first(a) }));
    expectPure(a.document, () =>
      execute(a.document, 'associate_dimension', { id: first(a), refs: [{ entityId: circle, feature: 'self' }] }),
    );
  });

  it('rejects bad input without changing the document', () => {
    const id = aligned();
    const withDim = execute(doc, 'add_dimension', { dimensionKind: 'radial', refs: [{ entityId: circle, feature: 'edge' }] });
    const dim = first(withDim);
    const bad = (params: object): void => expectNoOp(execute(doc, 'add_dimension', params), doc);
    bad({
      dimensionKind: 'aligned',
      refs: [
        { entityId: 'nope', feature: 'start' },
        { entityId: poly, feature: 'end' },
      ],
    });
    bad({
      dimensionKind: 'aligned',
      refs: [
        { entityId: poly, feature: 'vertex' },
        { entityId: poly, feature: 'end' },
      ],
    });
    bad({
      dimensionKind: 'aligned',
      refs: [
        { entityId: poly, feature: 'vertex', index: 9 },
        { entityId: poly, feature: 'end' },
      ],
    });
    bad({
      dimensionKind: 'aligned',
      refs: [
        { entityId: circle, feature: 'vertex', index: 0 },
        { entityId: poly, feature: 'end' },
      ],
    });
    bad({
      dimensionKind: 'aligned',
      refs: [
        { entityId: poly, feature: 'edge', index: 5 },
        { entityId: poly, feature: 'end' },
      ],
    });
    bad({ dimensionKind: 'aligned', refs: [{ entityId: poly, feature: 'start' }] });
    bad({ dimensionKind: 'radial', refs: [{ entityId: poly, feature: 'start' }] });
    bad({ dimensionKind: 'radial', entityIds: [poly], refs: [{ entityId: circle, feature: 'edge' }] });
    bad({ dimensionKind: 'radial' });
    bad({
      dimensionKind: 'angular',
      refs: [
        { entityId: poly, feature: 'edge', index: 0 },
        { entityId: poly, feature: 'start' },
      ],
    });
    const doc2 = withDim.document;
    expectNoOp(execute(doc2, 'associate_dimension', { id: 'nope', refs: [] }), doc2);
    expectNoOp(execute(doc2, 'associate_dimension', { id: poly, refs: [{ entityId: circle, feature: 'edge' }] }), doc2);
    expectNoOp(execute(doc2, 'associate_dimension', { id: dim, refs: [{ entityId: poly, feature: 'end' }] }), doc2);
    expectNoOp(execute(doc2, 'dissociate_dimension', { id: 'nope' }), doc2);
    expectNoOp(execute(doc2, 'check_dimensions', { ids: [poly] }), doc2);
    const orphan = execute(execute(doc2, 'delete_entities', { ids: [circle] }).document, 'check_dimensions', {});
    expect(orphan.summary).toContain('1 broken');
    expect(id).toMatch(/^dim-/);
  });

  it('dissociate refuses a dimension that has neither live geometry nor anchors', () => {
    const lines = execute(execute(doc, 'draw_polyline', { points: xy(0, 0, 10, 0) }).document, 'draw_point', { position: [3, 3, 0] });
    const [a, b] = [Object.values(lines.document.entities).find((e) => e.kind === 'line')!.id, first(lines)];
    const made = execute(lines.document, 'add_dimension', { dimensionKind: 'linear', entityIds: [a, b] });
    const gone = execute(made.document, 'delete_entities', { ids: [b] }).document;
    expectNoOp(execute(gone, 'dissociate_dimension', { id: first(made) }), gone);
  });
});

describe('dimension text placeholder', () => {
  const base = { dimensionKind: 'linear' as const, precision: 1 };
  it('substitutes every <> with the value and drops the tolerance', () => {
    expect(dimensionText({ ...base, label: '2x <> / <>', tolerance: '±1' }, 12.34, 2)).toBe('2x 12.3 / 12.3');
  });
  it('without <> the label is verbatim, without a label the value + tolerance', () => {
    expect(dimensionText({ ...base, label: 'REF' }, 5, 2)).toBe('REF');
    expect(dimensionText({ ...base, tolerance: 'H7' }, 5, 2)).toBe('5.0 H7');
  });
});

describe('exports and render_view read the evaluated points', () => {
  const { doc, poly } = scene();
  const made = execute(doc, 'add_dimension', {
    dimensionKind: 'aligned',
    refs: [
      { entityId: poly, feature: 'vertex', index: 0 },
      { entityId: poly, feature: 'vertex', index: 2 },
    ],
    precision: 1,
  });
  const id = first(made);
  const edited = edit(made.document, poly, { points: [...xy(0, 0, 40, 0, 40, 60)] });
  const longer = Math.hypot(40, 60).toFixed(1);

  it('export_dxf / export_svg draw the value of the edited geometry, not the stored one', () => {
    for (const command of ['export_dxf', 'export_svg']) {
      const before = execute(made.document, command, {});
      const after = execute(edited, command, {});
      const text = (result: typeof before): string => JSON.stringify(result.data);
      expect(text(before)).toContain('50.0');
      expect(text(after)).toContain(longer);
      expect(text(after)).not.toContain('50.0');
    }
  });

  it('a broken dimension still exports and renders its last points', () => {
    const gone = execute(made.document, 'delete_entities', { ids: [poly] }).document;
    expect(JSON.stringify(execute(gone, 'export_svg', {}).data)).toContain('50.0');
    expect(execute(gone, 'export_svg', {}).data).toBeDefined();
    const svg = (execute(gone, 'render_view', { view: 'top', width: 400, height: 300, mode: 'vector' }).data as { svg: string }).svg;
    expect(svg).toContain(`data-entity-id="${id}"`);
    expect(svg).toContain('>50.0</tspan>');
  });

  it('render_view follows the edit', () => {
    const svg = (execute(edited, 'render_view', { view: 'top', width: 400, height: 300, mode: 'vector' }).data as { svg: string }).svg;
    expect(svg).toContain(`>${longer}</tspan>`);
  });
});
