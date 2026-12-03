import { describe, expect, it } from 'vitest';
import { type CadDocument, type Entity, type Vec2, createEmptyDocument, is3D } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { solidSegments, solidSnaps, solidSnapsNear } from '../../src/ui/viewport/2d/solidDrawing';
import { solidsInBox, solidsNear } from '../../src/ui/viewport/2d/solidPlanIndex';
import { segmentsDistSq } from '../../src/ui/viewport/2d/solidDrawingEdges';
import { entitiesInBox } from '../../src/ui/viewport/2d/boxSelect';
import { nearestEntityId } from '../../src/ui/viewport/2d/modifyHelpers';

/** Rotated boxes, cylinders (centre lines overshoot their outline) and a torus scattered over a 200 x 200 plan. */
function scatteredSolids(): CadDocument {
  let doc = createEmptyDocument();
  for (let i = 0; i < 24; i++) {
    const position = [(i % 6) * 35, Math.floor(i / 6) * 45, 0];
    if (i % 3 === 0) doc = execute(doc, 'add_box', { size: [8, 3 + (i % 4), 2], position, rotation: [0, 0, i * 13] }).document;
    else if (i % 3 === 1) doc = execute(doc, 'add_cylinder', { radius: 4, height: 9, position, rotation: [90, 0, i * 7] }).document;
    else doc = execute(doc, 'add_torus', { majorRadius: 5, minorRadius: 1.5, position }).document;
  }
  return doc;
}

const solidsOf = (doc: CadDocument): Entity[] => doc.order.map((id) => doc.entities[id] as Entity).filter(is3D);

describe('solid plan index (2D broad phase)', () => {
  it('finds every solid whose drawing comes within reach, in document order', () => {
    const doc = scatteredSolids();
    for (const point of [
      [0, 0],
      [37, 41],
      [100, 140],
      [-30, -30],
      [175, 20],
    ] as Vec2[]) {
      for (const radius of [0.5, 6, 25]) {
        const near = solidsNear(doc, point, radius);
        const reached = solidsOf(doc).filter((solid) => segmentsDistSq(solidSegments(doc, solid), point) <= radius * radius);
        for (const solid of reached) expect(near).toContain(solid);
        expect(near).toEqual(solidsOf(doc).filter((solid) => near.includes(solid)));
      }
    }
  });

  it('snaps near the cursor exactly as the snaps of every solid filtered to the aperture', () => {
    const doc = scatteredSolids();
    const visible = (): boolean => true;
    for (const point of [
      [1, 1],
      [36, 44],
      [70, 92],
      [140, 135],
    ] as Vec2[]) {
      const radius = 4;
      const within = (s: { x: number; y: number }): boolean => Math.hypot(s.x - point[0], s.y - point[1]) <= radius;
      const everySolid = solidsOf(doc)
        .flatMap((solid) => solidSnaps(doc, solid))
        .filter(within);
      expect(solidSnapsNear(doc, point, radius, visible, undefined).filter(within)).toEqual(everySolid);
    }
    const hidden = solidsOf(doc)[0] as Entity;
    expect(solidSnapsNear(doc, [0, 0], 4, (entity) => entity !== hidden, undefined)).not.toEqual(
      expect.arrayContaining(solidSnaps(doc, hidden)),
    );
  });

  it('picks and box-selects as a scan of every solid would', () => {
    const doc = scatteredSolids();
    const brutePick = (point: Vec2, tolerance: number): string | null => {
      let best: string | null = null;
      let bestScore = tolerance * tolerance;
      for (const solid of solidsOf(doc)) {
        const score = segmentsDistSq(solidSegments(doc, solid), point);
        if (score < bestScore) [best, bestScore] = [solid.id, score];
      }
      return best;
    };
    for (const point of [
      [4, 1],
      [33, 44],
      [105, 90],
      [300, 300],
    ] as Vec2[]) {
      expect(nearestEntityId(doc, point, 3)).toBe(brutePick(point, 3));
    }
    const all = solidsOf(doc).map((solid) => solid.id);
    expect(entitiesInBox(doc, [-50, -50], [400, 400])).toEqual(all);
    expect(entitiesInBox(doc, [400, 400], [-50, -50])).toEqual(all);
    const window = entitiesInBox(doc, [-10, -10], [50, 50]);
    const crossing = entitiesInBox(doc, [50, 50], [-10, -10]);
    expect(window.length).toBeGreaterThan(0);
    expect(crossing.length).toBeGreaterThan(window.length);
    expect(solidsInBox(doc, { minX: 500, minY: 500, maxX: 600, maxY: 600 })).toEqual([]);
  });
});
