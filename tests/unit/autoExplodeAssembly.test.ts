/** 09 EXP VC-EXP-19: exploded mode on a 124-body assembly (docs/design/09-exploded-mode/validation/plans/radial_engine.json). */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { activeExplodeOffsets } from '@core/geometry/explodedOffsets';
import { boundsCenter, boundsOverlap, entityBoundsInDoc, type Bounds } from '@core/geometry/bounds';
import { createEmptyDocument, type CadDocument, type Vec3 } from '@core/model/types';

interface Plan {
  actions: { command: string; params: Record<string, unknown>; as?: string }[];
}

const PLAN = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../docs/design/09-exploded-mode/validation/plans/radial_engine.json'), 'utf8'),
) as Plan;

const engine = (): CadDocument => execute(createEmptyDocument(), 'build_project', { actions: PLAN.actions }).document;

function overlappingPairs(doc: CadDocument, offsets: ReadonlyMap<string, Vec3>): number {
  const boxes = doc.order.map((id): Bounds => {
    const entity = doc.entities[id];
    if (entity === undefined) throw new Error(id);
    const box = entityBoundsInDoc(doc, entity);
    const shift = offsets.get(id) ?? [0, 0, 0];
    return {
      min: [box.min[0] + shift[0], box.min[1] + shift[1], box.min[2] + shift[2]],
      max: [box.max[0] + shift[0], box.max[1] + shift[1], box.max[2] + shift[2]],
    };
  });
  let pairs = 0;
  boxes.forEach((a, i) => {
    for (const b of boxes.slice(i + 1)) if (boundsOverlap(a, b)) pairs += 1;
  });
  return pairs;
}

describe('auto_explode on a 124-body radial engine (09 EXP VC-EXP-19)', () => {
  it('moves every body outward, leaves placements alone and separates the parts', () => {
    const doc = engine();
    expect(doc.order).toHaveLength(124);
    const kinds = new Set(doc.order.map((id) => doc.entities[id]?.kind));
    expect([...kinds].sort()).toEqual(['box', 'cylinder', 'instance', 'sphere', 'torus']);

    const result = execute(doc, 'auto_explode', {});
    const data = result.data as { bodies: number; moved: number; center: Vec3 };
    expect(data.bodies).toBe(124);
    expect(data.moved).toBe(124);
    expect(result.document.entities).toBe(doc.entities);

    const offsets = activeExplodeOffsets(result.document.explodedViews, result.document.activeExplodedView);
    for (const [id, vector] of offsets) {
      const entity = doc.entities[id];
      if (entity === undefined) throw new Error(id);
      const center = boundsCenter(entityBoundsInDoc(doc, entity));
      const outward =
        (center[0] - data.center[0]) * vector[0] + (center[1] - data.center[1]) * vector[1] + (center[2] - data.center[2]) * vector[2];
      expect(outward).toBeGreaterThan(0);
    }

    const assembled = overlappingPairs(doc, new Map());
    const exploded = overlappingPairs(doc, offsets);
    expect(assembled).toBeGreaterThan(200);
    expect(exploded).toBeLessThan(assembled * 0.2);

    const wider = execute(result.document, 'set_active_exploded_view', { id: 'explode-auto', scale: 3 }).document;
    expect(overlappingPairs(doc, activeExplodeOffsets(wider.explodedViews, wider.activeExplodedView))).toBeLessThanOrEqual(exploded);
  });

  it('axis layout along the engine axis moves parts only along Y', () => {
    const result = execute(engine(), 'auto_explode', { axis: 'y' });
    const offsets = result.document.explodedViews?.['explode-auto']?.offsets ?? [];
    expect(offsets.length).toBeGreaterThan(100);
    expect(offsets.every((offset) => offset.vector[0] === 0 && offset.vector[2] === 0)).toBe(true);
  });
});
