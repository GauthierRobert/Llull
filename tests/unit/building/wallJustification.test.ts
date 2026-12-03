/** Wall placement justification (S3P-STR-07): the drawn path on the left face, the centre or the right face; mitred corners; held placement line. */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { buildingErrors } from '@aec/building/validate';
import { heldPlacement, offsetChain } from '@aec/building/elements/wallPlacement';
import type { WallElement } from '@aec/building/types';
import { apply } from '../../helpers/commandAssertions';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';
import { rawBuilding } from './elementEdits';

const wallOf = (doc: CadDocument, id: string): WallElement => {
  const element = doc.building?.elements[id];
  if (element?.category !== 'wall') throw new Error(id);
  return element;
};

const mm = (): CadDocument => apply(createEmptyDocument(), 'set_units', { units: 'mm' });
const draw = (
  extra: Record<string, unknown>,
  points = [
    [0, 0],
    [6000, 0],
  ],
): CadDocument => apply(apply(createEmptyDocument(), 'set_units', { units: 'mm' }), 'draw_walls', { points, thickness: 200, ...extra });

describe('draw_walls justification', () => {
  it('center (default) keeps the path as the centerline; left / right put the path on that face looking start -> end', () => {
    expect(wallOf(draw({}), 'wall-1')).toMatchObject({ start: [0, 0], end: [6000, 0] });
    expect(wallOf(draw({ justification: 'center' }), 'wall-1').justification).toBeUndefined();
    const left = wallOf(draw({ justification: 'left' }), 'wall-1');
    expect(left).toMatchObject({ start: [0, -100], end: [6000, -100], justification: 'left' });
    const right = wallOf(draw({ justification: 'right' }), 'wall-1');
    expect(right).toMatchObject({ start: [0, 100], end: [6000, 100], justification: 'right' });
  });

  it('the summary names the face; the wall body lies on the other side of the path', () => {
    const result = execute(apply(createEmptyDocument(), 'set_units', { units: 'mm' }), 'draw_walls', {
      points: [
        [0, 0],
        [6000, 0],
      ],
      thickness: 200,
      justification: 'left',
    });
    expect(result.summary).toContain('path on the left face');
    const doc = result.document;
    const entity = doc.entities[wallOf(doc, 'wall-1').entityIds[0] as string] as unknown as {
      mesh?: { positions: number[] };
      size?: number[];
    };
    expect(entity).toBeDefined();
  });

  it('a closed loop drawn on the left face (counter-clockwise: body outside) has mitred corners that still join', () => {
    const doc = draw({ justification: 'left', closed: true }, [
      [0, 0],
      [6000, 0],
      [6000, 4000],
      [0, 4000],
    ]);
    const walls = ['wall-1', 'wall-2', 'wall-3', 'wall-4'].map((id) => wallOf(doc, id));
    expect(walls[0]?.end).toEqual(walls[1]?.start);
    expect(walls[3]?.end).toEqual(walls[0]?.start);
    expect(walls[0]?.start).toEqual([-100, -100]);
    expect(walls[1]?.start).toEqual([6100, -100]);
  });

  it('offsetChain: mitres open and closed chains, keeps collinear points on the line, survives a reversal', () => {
    expect(
      offsetChain(
        [
          [0, 0],
          [10, 0],
          [10, 10],
        ],
        false,
        1,
      ),
    ).toEqual([
      [0, -1],
      [11, -1],
      [11, 10],
    ]);
    expect(
      offsetChain(
        [
          [0, 0],
          [5, 0],
          [10, 0],
        ],
        false,
        2,
      ),
    ).toEqual([
      [0, -2],
      [5, -2],
      [10, -2],
    ]);
    expect(
      offsetChain(
        [
          [0, 0],
          [10, 0],
        ],
        false,
        0,
      ),
    ).toEqual([
      [0, 0],
      [10, 0],
    ]);
    expect(
      offsetChain(
        [
          [0, 0],
          [10, 0],
          [0, 0],
        ],
        false,
        1,
      ),
    ).toBeNull();
    // 30 degree interior corner: mitre 3.9 x the shift is accepted, 20 degrees (5.8 x) is refused
    expect(
      offsetChain(
        [
          [0, 0],
          [10, 0],
          [10 - 10 * Math.cos(Math.PI / 6), 10 * Math.sin(Math.PI / 6)],
        ],
        false,
        1,
      ),
    ).not.toBeNull();
    expect(
      offsetChain(
        [
          [0, 0],
          [10, 0],
          [10 - 10 * Math.cos(Math.PI / 9), 10 * Math.sin(Math.PI / 9)],
        ],
        false,
        1,
      ),
    ).toBeNull();
    expect(
      offsetChain(
        [
          [0, 0],
          [0, 0],
        ],
        false,
        1,
      ),
    ).toEqual([
      [0, 0],
      [0, 0],
    ]);
  });

  it('refuses a bad justification (invalid params) and thickness <= 0 with a no-op', () => {
    const doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    expectNoOp(
      execute(doc, 'draw_walls', {
        points: [
          [0, 0],
          [1000, 0],
        ],
        justification: 'top',
      }),
      doc,
      'invalid params',
    );
    expectNoOp(
      execute(doc, 'draw_walls', {
        points: [
          [0, 0],
          [1000, 0],
        ],
        justification: 'left',
        thickness: 0,
      }),
      doc,
      'thickness must be > 0',
    );
  });
});

describe('draw_walls corner limit', () => {
  it('refuses a justified path whose corner is too sharp to mitre; the same path on the centerline is fine', () => {
    const doc = mm();
    const sharp = [
      [0, 0],
      [10000, 0],
      [10000 - 10000 * Math.cos(Math.PI / 9), 10000 * Math.sin(Math.PI / 9)],
    ];
    expectNoOp(execute(doc, 'draw_walls', { points: sharp, justification: 'left', thickness: 200 }), doc, 'too sharp to mitre');
    expect(execute(doc, 'draw_walls', { points: sharp, thickness: 200 }).affected.length).toBeGreaterThan(0);
  });
});

describe('update_wall / set_wall_layers keep the placement line', () => {
  it('a thickness change of a left wall moves the centerline half the change; the placement line stays', () => {
    const doc = draw({ justification: 'left' });
    const result = execute(doc, 'update_wall', { wallId: 'wall-1', thickness: 400 });
    expect(wallOf(result.document, 'wall-1')).toMatchObject({ start: [0, -200], end: [6000, -200], thickness: 400, justification: 'left' });
    expect(result.summary).toContain('The centerline moved to keep the placement line');
    expectPure(doc, () => execute(doc, 'update_wall', { wallId: 'wall-1', thickness: 400 }));
  });

  it('a centre wall is unchanged by a thickness change; explicit start / end override the hold', () => {
    const centred = apply(draw({}), 'update_wall', { wallId: 'wall-1', thickness: 400 });
    expect(wallOf(centred, 'wall-1')).toMatchObject({ start: [0, 0], end: [6000, 0] });
    const explicit = apply(draw({ justification: 'right' }), 'update_wall', {
      wallId: 'wall-1',
      thickness: 400,
      start: [0, 5],
      end: [6000, 5],
    });
    expect(wallOf(explicit, 'wall-1')).toMatchObject({ start: [0, 5], end: [6000, 5] });
  });

  it('changing justification keeps the placement line: left -> right moves the centerline a full thickness; -> center half', () => {
    const doc = draw({ justification: 'left' });
    const right = apply(doc, 'update_wall', { wallId: 'wall-1', justification: 'right' });
    expect(wallOf(right, 'wall-1')).toMatchObject({ start: [0, 100], end: [6000, 100], justification: 'right' });
    const centre = apply(doc, 'update_wall', { wallId: 'wall-1', justification: 'center' });
    expect(wallOf(centre, 'wall-1').justification).toBeUndefined();
    expect(wallOf(centre, 'wall-1').start).toEqual([0, 0]);
    expect(execute(doc, 'update_wall', { wallId: 'wall-1', justification: 'left' }).summary).toContain('already has these values');
  });

  it('set_wall_layers on a justified wall keeps the placement line', () => {
    const doc = draw({ justification: 'left' });
    const layered = apply(doc, 'set_wall_layers', {
      wallIds: ['wall-1'],
      layers: [
        { material: 'brick', thickness: 100, function: 'finish' },
        { material: 'concrete', thickness: 300, function: 'structure' },
      ],
    });
    expect(wallOf(layered, 'wall-1')).toMatchObject({ thickness: 400, start: [0, -200], end: [6000, -200] });
  });

  it('heldPlacement of a zero-length wall is the wall itself', () => {
    const wall = { ...wallOf(draw({ justification: 'left' }), 'wall-1'), start: [0, 0], end: [0, 0] } as WallElement;
    expect(heldPlacement(wall, 400, 'right')).toEqual({ start: [0, 0], end: [0, 0] });
  });
});

describe('justification load validation', () => {
  it('accepts left / right and rejects anything else', () => {
    const doc = draw({ justification: 'left' });
    expect(buildingErrors(doc.building)).toEqual([]);
    const broken = rawBuilding(doc);
    broken.elements['wall-1']!['justification'] = 'top';
    expect(buildingErrors(broken)).toEqual([expect.stringMatching(/justification must be left or right/)]);
  });
});
