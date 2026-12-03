/** 09 EXP: one-click exploded mode. Expected numbers come from docs/design/09-exploded-mode/validation/expected_results.json. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { activeExplodeOffsets, withExplodedPositions } from '@core/geometry/explodedOffsets';
import { explodeLayout, MAX_EXPLODE_BODIES } from '@core/geometry/explodeLayout';
import { mechanismProblems } from '@core/commands/persistence/mechanismValidation';
import { createEmptyDocument, type CadDocument, type Vec3 } from '@core/model/types';

interface SceneStep {
  command: string;
  params: Record<string, unknown>;
}
interface Case {
  vc: string;
  scene: string;
  params: Record<string, unknown>;
  idsOf?: number[];
  offsets: (Vec3 | null)[];
  maxDistance: number;
  moved: number;
  layout: string;
}
interface Refusal {
  vc: string;
  scene: string;
  params: Record<string, unknown>;
  idsOf?: number[];
  code: string;
}
interface Pack {
  tolerance: number;
  scenes: Record<string, SceneStep[]>;
  cases: Case[];
  refusals: Refusal[];
  scale: { scene: string; scale: number; offsets: Vec3[] };
}

const PACK = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../docs/design/09-exploded-mode/validation/expected_results.json'), 'utf8'),
) as Pack;
const VIEW = 'explode-auto';

function scene(name: string): { doc: CadDocument; ids: string[] } {
  let doc = createEmptyDocument();
  const ids: string[] = [];
  for (const step of PACK.scenes[name] ?? []) {
    const result = execute(doc, step.command, step.params);
    doc = result.document;
    ids.push(result.affected[0] ?? '');
  }
  return { doc, ids };
}

const withIds = (params: Record<string, unknown>, ids: string[], idsOf: number[] | undefined): Record<string, unknown> =>
  idsOf === undefined ? params : { ...params, ids: idsOf.map((index) => ids[index] ?? '') };

function expectVector(actual: Vec3 | undefined, expected: Vec3 | null | undefined): void {
  if (expected === null || expected === undefined) {
    expect(actual).toBeUndefined();
    return;
  }
  expect(actual).toBeDefined();
  expected.forEach((value, axis) => expect(Math.abs((actual?.[axis] ?? NaN) - value)).toBeLessThanOrEqual(PACK.tolerance));
}

describe('auto_explode (09 EXP)', () => {
  it.each(PACK.cases)('$vc: $scene $params gives the closed-form offsets and shows the view', (c) => {
    const { doc, ids } = scene(c.scene);
    const result = execute(doc, 'auto_explode', withIds(c.params, ids, c.idsOf));
    expect(result.affected).toEqual([VIEW]);
    const offsets = activeExplodeOffsets(result.document.explodedViews, result.document.activeExplodedView);
    ids.forEach((id, index) => expectVector(offsets.get(id), c.offsets[index]));
    const data = result.data as { bodies: number; moved: number; maxDistance: number; layout: string; viewId: string };
    expect(data.moved).toBe(c.moved);
    expect(data.bodies).toBe(c.idsOf?.length ?? ids.length);
    expect(data.layout).toBe(c.layout);
    expect(data.viewId).toBe(VIEW);
    expect(data.maxDistance).toBeCloseTo(c.maxDistance, 9);
    expect(result.document.activeExplodedView).toEqual({ id: VIEW });
    expect(result.document.entities).toBe(doc.entities);
    expect(result.summary).toContain('placements unchanged');
  });

  it.each(PACK.refusals)('$vc: $scene $params refuses with $code and leaves the document alone', (r) => {
    const { doc, ids } = scene(r.scene);
    const result = execute(doc, 'auto_explode', withIds(r.params, ids, r.idsOf));
    expect(result.error?.code).toBe(r.code);
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    expect(result.summary).toContain(r.code);
  });

  it('VC-EXP-08/09: an empty document, an unknown id and a 2D shape are refused by name', () => {
    expect(execute(createEmptyDocument(), 'auto_explode', {}).error?.code).toBe('EXP_TOO_FEW_BODIES');
    const { doc, ids } = scene('tri');
    const line = execute(doc, 'draw_polyline', {
      points: [
        [0, 0],
        [5, 5],
      ],
    });
    const refused = execute(line.document, 'auto_explode', { ids: [ids[0], 'nope', line.affected[0]] });
    expect(refused.error?.code).toBe('EXP_NOT_A_BODY');
    expect(refused.error?.ids).toEqual(['nope', line.affected[0]]);
    expect(refused.summary).toContain("'nope'");
    expect(execute(doc, 'auto_explode', { ids: ['nope'] }).summary).toContain('is not a body');
  });

  it('VC-EXP-10: 2D shapes and bodies on a hidden layer are not exploded and do not shift the centre', () => {
    const { doc, ids } = scene('tri');
    const line = execute(doc, 'draw_polyline', {
      points: [
        [100, 100],
        [200, 200],
      ],
    });
    const layer = execute(line.document, 'add_layer', { name: 'hidden' });
    const layerId = layer.affected[0] ?? '';
    const far = execute(layer.document, 'add_box', { size: [2, 2, 2], position: [500, 0, 0] });
    const moved = execute(far.document, 'set_entity_layer', { entityId: far.affected[0], layerId });
    const hidden = execute(moved.document, 'update_layer', { id: layerId, visible: false });
    expect(hidden.document.layers[layerId]?.visible).toBe(false);
    const result = execute(hidden.document, 'auto_explode', {});
    const view = result.document.explodedViews?.[VIEW];
    expect(view?.offsets.map((offset) => offset.target)).toEqual(ids);
    expectVector(view?.offsets[0]?.vector, [-5, -10, -2]);
  });

  it('VC-EXP-11: scale multiplies the drawn offsets, in the viewport helper and in the render copy; 1 is not stored', () => {
    const { doc, ids } = scene(PACK.scale.scene);
    const exploded = execute(doc, 'auto_explode', {}).document;
    const scaled = execute(exploded, 'set_active_exploded_view', { id: VIEW, scale: PACK.scale.scale });
    expect(scaled.document.activeExplodedView).toEqual({ id: VIEW, scale: PACK.scale.scale });
    expect(scaled.summary).toContain('at scale 0.5');
    const offsets = activeExplodeOffsets(scaled.document.explodedViews, scaled.document.activeExplodedView);
    ids.forEach((id, index) => expectVector(offsets.get(id), PACK.scale.offsets[index]));
    const drawn = withExplodedPositions(scaled.document);
    const first = ids[0] ?? '';
    const before = doc.entities[first]?.position ?? [0, 0, 0];
    const expected = PACK.scale.offsets[0] ?? [0, 0, 0];
    expectVector(drawn.entities[first]?.position, [before[0] + expected[0], before[1] + expected[1], before[2] + expected[2]]);
    expect(scaled.document.entities).toBe(doc.entities);

    const override = activeExplodeOffsets(scaled.document.explodedViews, scaled.document.activeExplodedView, 0);
    expect(override.get(first)?.every((component) => component === 0)).toBe(true);
    const stored = exploded.explodedViews?.[VIEW]?.offsets[0]?.vector;
    expect(activeExplodeOffsets(exploded.explodedViews, exploded.activeExplodedView).get(first)).toBe(stored);

    expect(execute(exploded, 'set_active_exploded_view', { id: VIEW, scale: 1 }).document.activeExplodedView).toEqual({ id: VIEW });
    for (const bad of [-1, 101]) {
      const rejected = execute(exploded, 'set_active_exploded_view', { id: VIEW, scale: bad });
      expect(rejected.rejected).toBe(true);
      expect(rejected.document).toBe(exploded);
    }
  });

  it('VC-EXP-12: re-running on the shown auto view keeps its scale; activate:false leaves the shown view alone', () => {
    const { doc } = scene('tri');
    const exploded = execute(doc, 'auto_explode', {}).document;
    const scaled = execute(exploded, 'set_active_exploded_view', { id: VIEW, scale: 0.5 }).document;
    const again = execute(scaled, 'auto_explode', { axis: 'x' });
    expect(again.document.activeExplodedView).toEqual({ id: VIEW, scale: 0.5 });
    expect(again.document.explodedViews?.[VIEW]?.auto).toEqual({ factor: 1, axis: [1, 0, 0] });

    const stored = execute(doc, 'auto_explode', { activate: false });
    expect(stored.document.activeExplodedView).toBeUndefined();
    expect(stored.document.explodedViews?.[VIEW]?.offsets).toHaveLength(3);
    expect(stored.summary).toContain('stored');
  });

  it('VC-EXP-13: a second call replaces the single auto view, other views stay, and the command is pure', () => {
    const { doc, ids } = scene('tri');
    const authored = execute(doc, 'create_exploded_view', { name: 'mine', offsets: [{ target: ids[0], vector: [0, 0, 9] }] });
    const before = structuredClone(authored.document);
    const first = execute(authored.document, 'auto_explode', {});
    const second = execute(first.document, 'auto_explode', { factor: 2 });
    expect(authored.document).toEqual(before);
    expect(Object.keys(second.document.explodedViews ?? {})).toEqual([authored.affected[0], VIEW]);
    expect(second.document.explodedViews?.[VIEW]?.auto).toEqual({ factor: 2 });
    expectVector(second.document.explodedViews?.[VIEW]?.offsets[0]?.vector, [-10, -20, -4]);
    expect(first.document.explodedViews?.[VIEW]?.auto).toEqual({ factor: 1 });
    const reserved = execute(doc, 'create_exploded_view', { name: 'mine', id: VIEW, offsets: [{ target: ids[0], vector: [0, 0, 9] }] });
    expect(reserved.document).toBe(doc);
    expect(reserved.summary).toContain('reserved');
  });

  it('VC-EXP-01 (instances): an instance is exploded from the bounds of its component', () => {
    let doc = createEmptyDocument();
    const box = execute(doc, 'add_box', { size: [2, 2, 2] });
    doc = execute(box.document, 'create_component', { name: 'part', entityIds: box.affected }).document;
    const componentId = Object.keys(doc.components).at(-1);
    const a = execute(doc, 'insert_instance', { componentId, position: [0, 0, 0] });
    const b = execute(a.document, 'insert_instance', { componentId, position: [0, 0, 8] });
    const result = execute(b.document, 'auto_explode', { ids: [a.affected[0], b.affected[0]] });
    const offsets = result.document.explodedViews?.[VIEW]?.offsets ?? [];
    expectVector(offsets[0]?.vector, [0, 0, -4]);
    expectVector(offsets[1]?.vector, [0, 0, 4]);

    const c = execute(b.document, 'insert_instance', { componentId, position: [900, 0, 0] });
    const hiddenLink = { instanceId: c.affected[0] ?? '', componentId, overrides: { visible: false } };
    const withHiddenLink = { ...c.document, links: { 'link-1': hiddenLink } } as unknown as CadDocument;
    const visibleOnly = execute(withHiddenLink, 'auto_explode', {});
    const shown = visibleOnly.document.explodedViews?.[VIEW]?.offsets ?? [];
    expect(shown.map((offset) => offset.target)).not.toContain(c.affected[0]);
    expectVector(shown.find((offset) => offset.target === b.affected[0])?.vector, [0, 0, 4]);
  });

  it('VC-EXP-14: more than MAX_EXPLODE_BODIES bodies is refused', () => {
    const base = execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1] });
    const id = base.affected[0] ?? '';
    const template = base.document.entities[id];
    if (template === undefined) throw new Error('fixture');
    const entities: CadDocument['entities'] = {};
    const order: string[] = [];
    for (let i = 0; i <= MAX_EXPLODE_BODIES; i += 1) {
      entities[`b${i}`] = { ...template, id: `b${i}`, position: [i * 2, 0, 0] };
      order.push(`b${i}`);
    }
    const crowded: CadDocument = { ...base.document, entities, order };
    expect(explodeLayout(crowded, { factor: 1 })).toEqual({ ok: false, code: 'EXP_TOO_MANY_BODIES', ids: [] });
    const result = execute(crowded, 'auto_explode', {});
    expect(result.error?.code).toBe('EXP_TOO_MANY_BODIES');
    expect(result.document).toBe(crowded);
  });

  it('VC-EXP-15: the document validator accepts scale / auto records and reports bad ones', () => {
    const { doc } = scene('tri');
    const exploded = execute(doc, 'auto_explode', { axis: 'y' }).document;
    const scaled = execute(exploded, 'set_active_exploded_view', { id: VIEW, scale: 2 }).document;
    const asRecord = (d: CadDocument): Record<string, unknown> => d as unknown as Record<string, unknown>;
    expect(mechanismProblems(asRecord(scaled))).toEqual([]);
    for (const scale of [-1, 'x', Number.NaN, 101, 1e308]) {
      const problems = mechanismProblems({ ...asRecord(scaled), activeExplodedView: { id: VIEW, scale } });
      expect(problems).toEqual(['activeExplodedView: scale must be a finite number from 0 to 100']);
    }
    const view = scaled.explodedViews?.[VIEW];
    for (const auto of [{ factor: 0 }, { factor: 101 }, { factor: 1, axis: [1, 0] }, 'radial']) {
      const problems = mechanismProblems({ ...asRecord(scaled), explodedViews: { [VIEW]: { ...view, auto } } });
      expect(problems).toEqual([`explodedView '${VIEW}': auto must be { factor in (0, 100], axis?: [x,y,z] }`]);
    }
  });
});
