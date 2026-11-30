import { describe, it, expect } from 'vitest';
import { createEmptyDocument, type CadDocument, type DimensionEntity, type Entity } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { entityBoundsInDoc } from '@core/geometry/bounds';
import { dimensionDrawing } from '@core/geometry/dimensionAnnotation';
import { dimensionHealth, resolveDimensionTargets } from '@core/geometry/dimensionRefs';
import { expectNoOp, expectPure } from '../helpers/expectNoOp';
import { xy } from '../helpers/xy';

const first = (result: { affected: readonly string[] }): string => result.affected[0]!;
const dimensionOf = (doc: CadDocument, id: string): DimensionEntity => doc.entities[id] as DimensionEntity;
const sourcesOf = (doc: CadDocument, d: DimensionEntity): Array<Entity | undefined> => d.entityIds.map((id) => doc.entities[id]);
const drawingOf = (doc: CadDocument, id: string): ReturnType<typeof dimensionDrawing> => {
  const d = dimensionOf(doc, id);
  return dimensionDrawing(d.dimensionKind, resolveDimensionTargets(sourcesOf(doc, d), d), d.offset ?? 5);
};
const valueOf = (doc: CadDocument, id: string): number | null => drawingOf(doc, id)?.value ?? null;
const status = (doc: CadDocument, id: string): string =>
  dimensionHealth(dimensionOf(doc, id), sourcesOf(doc, dimensionOf(doc, id))).associative;

/** Open square-ish polyline (0,0) (40,0) (40,30) (0,30): vertex 0 -> 3 measured by an aligned dimension (distance 30) and edge 1 / edge 2 by an angular one. */
function build(closed = false): { doc: CadDocument; poly: string; aligned: string; angular: string } {
  let doc = createEmptyDocument();
  const run = (command: string, params: object): string => {
    const result = execute(doc, command, params);
    doc = result.document;
    return first(result);
  };
  const poly = run('draw_polyline', { points: xy(0, 0, 40, 0, 40, 30, 0, 30), closed });
  const aligned = run('add_dimension', {
    dimensionKind: 'aligned',
    refs: [
      { entityId: poly, feature: 'vertex', index: 0 },
      { entityId: poly, feature: 'vertex', index: 3 },
    ],
  });
  const angular = run('add_dimension', {
    dimensionKind: 'angular',
    refs: [
      { entityId: poly, feature: 'edge', index: 0 },
      { entityId: poly, feature: 'edge', index: 1 },
    ],
  });
  return { doc, poly, aligned, angular };
}

describe('refs survive commands that renumber vertices', () => {
  it('fillet_2d / chamfer_2d: later vertices and edges shift, the filleted vertex breaks and is named', () => {
    const { doc, poly, aligned, angular } = build();
    const atCorner = execute(doc, 'add_dimension', {
      dimensionKind: 'aligned',
      refs: [
        { entityId: poly, feature: 'vertex', index: 1 },
        { entityId: poly, feature: 'vertex', index: 2 },
      ],
    });
    const corner = first(atCorner);
    const past = execute(atCorner.document, 'fillet_2d', { id: poly, radius: 3, vertexIndex: 1 });
    expect(past.summary).toContain(`Dimension(s) ${aligned}, ${angular} follow`);
    expect(past.summary).toContain(`${corner} lost`);
    expect(past.affected).toEqual(expect.arrayContaining([aligned, angular, corner]));
    expect(dimensionOf(past.document, aligned).refs?.[1]?.index).toBe(4);
    expect(dimensionOf(past.document, angular).refs?.map((r) => r.index)).toEqual([0, 2]);
    expect(valueOf(past.document, aligned)).toBeCloseTo(30);
    expect(valueOf(past.document, angular)).toBeCloseTo(90);
    expect(status(past.document, aligned)).toBe('live');
    expect(status(past.document, angular)).toBe('live');
    expect(status(past.document, corner)).toBe('broken');
    const chamfered = execute(doc, 'chamfer_2d', { id: poly, distance: 3, vertexIndex: 2 });
    expect(dimensionOf(chamfered.document, aligned).refs?.[1]?.index).toBe(4);
    expect(valueOf(chamfered.document, aligned)).toBeCloseTo(30);
    expect(dimensionOf(chamfered.document, angular).refs?.map((r) => r.index)).toEqual([0, 1]);
    expect(status(chamfered.document, angular)).toBe('live');
  });

  it('a closed polyline filleted at vertex 0 shifts every edge, closing edge included', () => {
    const { doc, poly } = build(true);
    const closing = execute(doc, 'add_dimension', {
      dimensionKind: 'aligned',
      refs: [
        { entityId: poly, feature: 'edge', index: 3 },
        { entityId: poly, feature: 'vertex', index: 2 },
      ],
    });
    const filleted = execute(closing.document, 'fillet_2d', { id: poly, radius: 3, vertexIndex: 0 });
    expect(dimensionOf(filleted.document, first(closing)).refs?.map((r) => r.index)).toEqual([4, 3]);
    expect(status(filleted.document, first(closing))).toBe('live');
  });

  it('edit_vertices: move leaves refs, insert shifts, delete shifts or breaks, in one atomic call', () => {
    const { doc, poly, aligned, angular } = build();
    const moved = execute(doc, 'edit_vertices', { id: poly, ops: [{ op: 'move', index: 3, to: [0, 50] }] });
    expect(moved.affected).toEqual([poly]);
    expect(valueOf(moved.document, aligned)).toBeCloseTo(50);
    const inserted = execute(doc, 'edit_vertices', { id: poly, ops: [{ op: 'insert', afterIndex: 0, point: [20, 0] }] });
    expect(dimensionOf(inserted.document, aligned).refs?.map((r) => r.index)).toEqual([0, 4]);
    expect(dimensionOf(inserted.document, angular).refs?.map((r) => r.index)).toEqual([0, 2]);
    expect(valueOf(inserted.document, aligned)).toBeCloseTo(30);
    expect(inserted.summary).toContain('follow the renumbered vertices');
    const dropped = execute(doc, 'edit_vertices', { id: poly, ops: [{ op: 'delete', index: 1 }] });
    expect(dimensionOf(dropped.document, aligned).refs?.map((r) => r.index)).toEqual([0, 2]);
    expect(valueOf(dropped.document, aligned)).toBeCloseTo(30);
    expect(status(dropped.document, angular)).toBe('broken');
    expect(dropped.summary).toContain(`${angular} lost`);
    const referenced = execute(doc, 'edit_vertices', { id: poly, ops: [{ op: 'delete', index: 3 }] });
    expect(status(referenced.document, aligned)).toBe('broken');
    expect(valueOf(referenced.document, aligned)).toBeCloseTo(30);
    const chained = execute(doc, 'edit_vertices', {
      id: poly,
      ops: [
        { op: 'insert', afterIndex: 2, point: [40, 40] },
        { op: 'delete', index: 0 },
      ],
    });
    expect(status(chained.document, aligned)).toBe('broken');
    expect(dimensionOf(chained.document, angular).refs?.map((r) => r.index)).toEqual([MAX, 0]);
    expectPure(doc, () => execute(doc, 'edit_vertices', { id: poly, ops: [{ op: 'delete', index: 1 }] }));
  });

  it('closed delete of vertex 0 breaks both edges that touched it', () => {
    const { doc, poly, angular } = build(true);
    const closingEdge = execute(doc, 'add_dimension', {
      dimensionKind: 'angular',
      refs: [
        { entityId: poly, feature: 'edge', index: 3 },
        { entityId: poly, feature: 'edge', index: 0 },
      ],
    });
    const result = execute(closingEdge.document, 'edit_vertices', { id: poly, ops: [{ op: 'delete', index: 0 }] });
    expect(status(result.document, first(closingEdge))).toBe('broken');
    expect(dimensionOf(result.document, angular).refs?.map((r) => r.index)).toEqual([MAX, 0]);
    expect(status(result.document, angular)).toBe('broken');
  });

  it('an already-broken ref keeps its out-of-range index (never grows past the stored limit)', () => {
    const { doc, poly, aligned } = build();
    const once = execute(doc, 'edit_vertices', { id: poly, ops: [{ op: 'delete', index: 3 }] });
    const twice = execute(once.document, 'edit_vertices', { id: poly, ops: [{ op: 'insert', afterIndex: 0, point: [5, 0] }] });
    expect(dimensionOf(twice.document, aligned).refs?.[1]?.index).toBe(MAX);
  });
});

const MAX = 1_000_000;

describe('free dimensions, check_model, scene, bounds, exports', () => {
  it('moving a dissociated dimension moves its drawing; rotating it turns it', () => {
    const { doc, aligned } = build();
    const free = execute(doc, 'dissociate_dimension', { id: aligned }).document;
    const before = drawingOf(free, aligned)!;
    const moved = execute(free, 'move_entities', { ids: [aligned], delta: [10, 20, 0] }).document;
    const after = drawingOf(moved, aligned)!;
    expect(after.value).toBeCloseTo(before.value);
    expect(after.textAt[0] - before.textAt[0]).toBeCloseTo(10);
    expect(after.textAt[1] - before.textAt[1]).toBeCloseTo(20);
    const turned = execute(free, 'rotate_entity', { id: aligned, delta: [0, 0, Math.PI / 2] }).document;
    expect(drawingOf(turned, aligned)!.value).toBeCloseTo(before.value);
    expect(drawingOf(turned, aligned)!.textAt[0]).not.toBeCloseTo(before.textAt[0]);
  });

  it('check_model warns for an anchored broken dimension, errors for a legacy dangling one and for an empty one', () => {
    const { doc, poly, aligned } = build();
    const gone = execute(doc, 'delete_entities', { ids: [poly] });
    expect(gone.summary).toContain(`Dimension(s) ${aligned}`);
    const issues = (document: CadDocument): Array<{ severity: string; code: string }> =>
      (execute(document, 'check_model', {}).data as { issues: Array<{ severity: string; code: string }> }).issues;
    expect(
      issues(gone.document)
        .filter((i) => i.code === 'dangling_dimension_ref')
        .map((i) => i.severity),
    ).toEqual(['warning', 'warning']);
    const empty = {
      ...gone.document,
      entities: {
        ...gone.document.entities,
        [aligned]: { ...dimensionOf(gone.document, aligned), entityIds: [], anchors: undefined, refs: undefined } as unknown as Entity,
      },
    };
    expect(issues(empty).some((i) => i.code === 'broken_dimension_ref' && i.severity === 'error')).toBe(true);
    expect(execute(empty, 'check_dimensions', {}).summary).toContain('broken');
  });

  it('a kind change breaks with broken_dimension_ref', () => {
    const { doc, poly, aligned } = build();
    const retyped = { ...doc, entities: { ...doc.entities, [poly]: { ...doc.entities[poly]!, kind: 'point' } as unknown as Entity } };
    const found = (execute(retyped, 'check_model', {}).data as { issues: Array<{ code: string; id?: string }> }).issues;
    expect(found.some((i) => i.code === 'broken_dimension_ref')).toBe(true);
    expect(aligned).toMatch(/^dim-/);
  });

  it('scene reports the evaluated value of vertex refs and the associative state', () => {
    const { doc, poly, aligned } = build();
    const dimensions = (document: CadDocument): Array<{ id: string; value: number | null; associative?: string }> =>
      (execute(document, 'describe_scene', {}).data as { dimensions: Array<{ id: string; value: number | null; associative?: string }> })
        .dimensions;
    expect(dimensions(doc).find((d) => d.id === aligned)).toMatchObject({ value: expect.closeTo(30) });
    const gone = execute(doc, 'delete_entities', { ids: [poly] }).document;
    expect(dimensions(gone).find((d) => d.id === aligned)).toMatchObject({ associative: 'broken', value: expect.closeTo(30) });
    const free = execute(doc, 'dissociate_dimension', { id: aligned }).document;
    expect(dimensions(free).find((d) => d.id === aligned)?.associative).toBe('free');
  });

  it('bounds of a dimension follow the resolved vertices and then the anchors', () => {
    const { doc, poly, aligned } = build();
    const gone = execute(doc, 'delete_entities', { ids: [poly] }).document;
    const box = (document: CadDocument): readonly number[] => entityBoundsInDoc(document, dimensionOf(document, aligned)).max;
    expect(box(doc)[1]).toBeCloseTo(35);
    expect(box(gone)[1]).toBeCloseTo(35);
    const moved = {
      ...doc,
      entities: { ...doc.entities, [poly]: { ...doc.entities[poly]!, points: xy(0, 0, 40, 0, 40, 30, 0, 90) } as unknown as Entity },
    };
    expect(box(moved)[1]).toBeCloseTo(95);
  });

  it('export summaries warn DIMENSION_BROKEN_ANCHORED', () => {
    const { doc, poly } = build();
    const gone = execute(doc, 'delete_entities', { ids: [poly] }).document;
    expect(execute(gone, 'export_dxf', {}).summary).toContain('DIMENSION_BROKEN_ANCHORED');
    expect(execute(gone, 'export_svg', {}).summary).toContain('DIMENSION_BROKEN_ANCHORED');
    expect(execute(doc, 'export_svg', {}).summary).not.toContain('DIMENSION_BROKEN_ANCHORED');
  });
});

describe('replay and history', () => {
  it('replay_history re-creates the refs with the same ids', () => {
    const { doc, aligned } = build();
    const replayed = execute(doc, 'replay_history', {}).document;
    expect(dimensionOf(replayed, aligned)).toEqual(dimensionOf(doc, aligned));
  });

  it('suppressing the polyline step drops what depends on it; unsuppressing restores the same ids and live refs', () => {
    const { doc, poly, aligned } = build();
    const polyStep = doc.featureHistory[0]!.id;
    const off = execute(doc, 'set_step_suppressed', { stepId: polyStep, suppressed: true }).document;
    expect(off.entities[poly]).toBeUndefined();
    const dim = off.entities[aligned] as DimensionEntity | undefined;
    if (dim !== undefined) expect(dimensionHealth(dim, sourcesOf(off, dim)).associative).toBe('broken');
    const on = execute(off, 'set_step_suppressed', { stepId: polyStep, suppressed: false }).document;
    expect(on.order).toEqual(doc.order);
    expect(status(on, aligned)).toBe('live');
  });

  it('associate_dimension is a replayable step', () => {
    const { doc, poly, aligned } = build();
    const relinked = execute(doc, 'associate_dimension', {
      id: aligned,
      refs: [
        { entityId: poly, feature: 'vertex', index: 1 },
        { entityId: poly, feature: 'vertex', index: 2 },
      ],
    }).document;
    expect(relinked.featureHistory.at(-1)?.name).toBe('associate_dimension');
    expect(dimensionOf(execute(relinked, 'replay_history', {}).document, aligned)).toEqual(dimensionOf(relinked, aligned));
    expect(valueOf(relinked, aligned)).toBeCloseTo(30);
  });
});

describe('dimension rule gaps', () => {
  it('refuses entityIds that disagree with refs, and an unknown dimension kind', () => {
    const { doc, poly, aligned } = build();
    const refs = [{ entityId: poly, feature: 'start' as const }];
    expectNoOp(execute(doc, 'add_dimension', { dimensionKind: 'radial', entityIds: ['other'], refs }), doc);
    expectNoOp(execute(doc, 'add_dimension', { dimensionKind: 'bogus', refs }), doc);
    const bogus = {
      ...doc,
      entities: { ...doc.entities, [aligned]: { ...dimensionOf(doc, aligned), dimensionKind: 'bogus' } as unknown as Entity },
    };
    expectNoOp(execute(bogus, 'associate_dimension', { id: aligned, refs }), bogus);
  });
});

describe('anchor frame and exploded / split edges', () => {
  it('moving or rotating a live dimension never shifts its stored points (delete, associate, dissociate)', () => {
    const { doc, poly, aligned } = build();
    const reference = drawingOf(doc, aligned)!;
    const moved = execute(execute(doc, 'move_entities', { ids: [aligned], delta: [7, 9, 0] }).document, 'rotate_entity', {
      id: aligned,
      delta: [0, 0, 1],
    }).document;
    const gone = execute(moved, 'delete_entities', { ids: [poly] }).document;
    expect(drawingOf(gone, aligned)!.textAt).toEqual(reference.textAt);
    const relinked = execute(moved, 'associate_dimension', {
      id: aligned,
      refs: [
        { entityId: poly, feature: 'vertex', index: 0 },
        { entityId: poly, feature: 'vertex', index: 3 },
      ],
    }).document;
    expect(dimensionOf(relinked, aligned).position).toEqual([0, 0, 0]);
    expect(drawingOf(execute(relinked, 'delete_entities', { ids: [poly] }).document, aligned)!.textAt).toEqual(reference.textAt);
    const frozen = execute(moved, 'dissociate_dimension', { id: aligned }).document;
    expect(drawingOf(frozen, aligned)!.textAt[0]).toBeCloseTo(reference.textAt[0]);
    expect(drawingOf(frozen, aligned)!.textAt[1]).toBeCloseTo(reference.textAt[1]);
  });

  it('a free dimension moved then dissociated or re-associated is not transformed twice', () => {
    const { doc, poly, aligned } = build();
    const free = execute(doc, 'dissociate_dimension', { id: aligned }).document;
    const moved = execute(free, 'move_entities', { ids: [aligned], delta: [10, 20, 0] }).document;
    const shown = drawingOf(moved, aligned)!;
    const again = execute(moved, 'dissociate_dimension', { id: aligned }).document;
    expect(drawingOf(again, aligned)!.textAt).toEqual(shown.textAt);
    expect(dimensionOf(again, aligned).position).toEqual([0, 0, 0]);
    const relinked = execute(moved, 'associate_dimension', {
      id: aligned,
      refs: [
        { entityId: poly, feature: 'vertex', index: 0 },
        { entityId: poly, feature: 'vertex', index: 3 },
      ],
    }).document;
    expect(drawingOf(execute(relinked, 'delete_entities', { ids: [poly] }).document, aligned)!.value).toBeCloseTo(30);
  });

  it('explode_polyline re-points vertex, edge, start / end refs to the new lines', () => {
    const { doc, poly, aligned, angular } = build();
    const exploded = execute(doc, 'explode_polyline', { id: poly });
    expect(exploded.summary).toContain('now follow the new line segments');
    expect(exploded.affected).toEqual(expect.arrayContaining([aligned, angular]));
    expect(dimensionOf(exploded.document, aligned).refs?.map((r) => r.feature)).toEqual(['start', 'end']);
    expect(dimensionOf(exploded.document, aligned).entityIds.every((id) => exploded.document.entities[id]?.kind === 'line')).toBe(true);
    expect(valueOf(exploded.document, aligned)).toBeCloseTo(30);
    expect(status(exploded.document, aligned)).toBe('live');
    expect(valueOf(exploded.document, angular)).toBeCloseTo(90);
    expect(status(exploded.document, angular)).toBe('live');
  });

  it('explode_polyline: closed, start / end features, and refs without a counterpart break and are named', () => {
    const { doc, poly } = build(true);
    const made = execute(doc, 'add_dimension', {
      dimensionKind: 'aligned',
      refs: [
        { entityId: poly, feature: 'start' },
        { entityId: poly, feature: 'end' },
      ],
    });
    const orphan = {
      ...made.document,
      entities: {
        ...made.document.entities,
        ghost: {
          ...dimensionOf(made.document, first(made)),
          id: 'ghost',
          refs: [
            { entityId: poly, feature: 'vertex', index: 99 },
            { entityId: poly, feature: 'start' },
          ],
        },
      },
      order: [...made.document.order, 'ghost'],
    } as unknown as CadDocument;
    const exploded = execute(orphan, 'explode_polyline', { id: poly });
    expect(valueOf(exploded.document, first(made))).toBeCloseTo(30);
    expect(exploded.summary).toContain('ghost lost a reference');
    expectNoOp(execute(doc, 'explode_polyline', { id: 'nope' }), doc);
  });

  it('an insert that splits a referenced edge reports the dimension as resized', () => {
    const { doc, poly, angular } = build();
    const split = execute(doc, 'edit_vertices', { id: poly, ops: [{ op: 'insert', afterIndex: 0, point: [20, 0] }] });
    expect(split.summary).toContain(`${angular} reference an edge that was split`);
    const beyond = execute(doc, 'edit_vertices', { id: poly, ops: [{ op: 'insert', afterIndex: 2, point: [40, 40] }] });
    expect(beyond.summary).not.toContain('was split');
  });
});

describe('summary notes', () => {
  it('move / rotate name a dimension that follows its references; a free one is silent', () => {
    const { doc, aligned } = build();
    expect(execute(doc, 'move_entities', { ids: [aligned], delta: [1, 0, 0] }).summary).toContain(
      `Dimension(s) ${aligned} follow their references`,
    );
    expect(execute(doc, 'rotate_entity', { id: aligned, delta: [0, 0, 1] }).summary).toContain('dissociate_dimension');
    expect(execute(doc, 'rotate_entity', { id: aligned, delta: [0, 0, 1], pivot: [0, 0, 0] }).summary).toContain('follow their references');
    const free = execute(doc, 'dissociate_dimension', { id: aligned }).document;
    expect(execute(free, 'move_entities', { ids: [aligned], delta: [1, 0, 0] }).summary).not.toContain('follow their references');
  });

  it('explode_polyline lists the dimensions it broke in affected', () => {
    const { doc, poly, aligned } = build();
    const odd = {
      ...doc,
      entities: {
        ...doc.entities,
        [aligned]: {
          ...dimensionOf(doc, aligned),
          refs: [
            { entityId: poly, feature: 'vertex', index: 99 },
            { entityId: poly, feature: 'start' },
          ],
        } as unknown as Entity,
      },
    };
    expect(execute(odd, 'explode_polyline', { id: poly }).affected).toContain(aligned);
  });
});
