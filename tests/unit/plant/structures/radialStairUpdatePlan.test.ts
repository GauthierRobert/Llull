/**
 * Plant 06 STA-FU2c: update_radial_stair and the plan symbol of winder / spiral stairs. Winder base as radialStairs.test.ts (3 + 3 + 10 treads,
 * 17 risers). Hand numbers: rise 2400 / riserMax 180 = 14 risers of 171.4286, 13 treads = 3 straight + 3 winders + 7; winders 4 of 22.5 degrees,
 * 3 + 4 + 6 treads; spiral outerRadius 1000 on a 168.3 CHS: tread area 1/2 (1000^2 - 84.15^2) x 3 x sin 7.5 deg per tread.
 */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { RadialStairElement } from '@aec/building/types';
import { radialStairErrors } from '@aec/plant/structures/radial/radialValidate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { expectNoOp, expectPure } from '../../../helpers/expectNoOp';

const WINDER = {
  start: [0, 0, 0],
  rise: 3000,
  riserMax: 180,
  going: 280,
  straightTreads: 3,
  winders: 3,
  turn: 'left',
  walklineOffset: 300,
};
const SPIRAL = {
  start: [5000, 0, 0],
  rise: 3000,
  riserMax: 180,
  outerRadius: 900,
  treadAngle: Math.PI / 8,
  turn: 'left',
  columnProfile: 'CHS168.3x6.3',
};

const scene = (): CadDocument => {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_level', { name: 'Grade', elevation: 0, height: 3000 });
  return doc;
};
const stairOf = (doc: CadDocument, id: string): RadialStairElement => {
  const element = doc.building?.elements[id];
  if (element?.category !== 'radialStair') throw new Error('no radial stair');
  return element;
};
const withWinder = (): CadDocument => apply(scene(), 'add_winder_stair', WINDER);
const withSpiral = (): CadDocument => apply(scene(), 'add_spiral_stair', SPIRAL);

describe('update_radial_stair: winder', () => {
  it('re-resolves a lower rise with four winders: same id and mark, new treads and entities', () => {
    const doc = withWinder();
    const before = stairOf(doc, 'radialStair-1');
    const result = ok(doc, 'update_radial_stair', { id: 'radialStair-1', rise: 2400, winders: 4 });
    const stair = stairOf(result.document, 'radialStair-1');
    expect([stair.id, stair.mark, stair.levelId]).toEqual([before.id, before.mark, before.levelId]);
    expect(stair.riserCount).toBe(14);
    expect(stair.plates).toHaveLength(13);
    expect(stair.plates[12]?.top).toBeCloseTo(13 * (2400 / 14), 9);
    expect(stair.winder).toEqual({ going: 280, straightTreads: 3, winders: 4, walklineOffset: 300 });
    const info = data<{ winders: Array<{ angleDeg: number }>; secondFlightTreads: number; changed: string[] }>(doc, 'update_radial_stair', {
      id: 'radialStair-1',
      rise: 2400,
      winders: 4,
    });
    expect(info.winders.map((w) => w.angleDeg)).toEqual([22.5, 22.5, 22.5, 22.5]);
    expect(info.secondFlightTreads).toBe(6);
    expect(info.changed).toEqual(['rise', 'winders']);
    expect(result.affected).toContain('radialStair-1');
    expect(result.summary).toContain('Updated winder stair');
    expect(result.document.building?.elementOrder.filter((id) => id === 'radialStair-1')).toHaveLength(1);
    expect(Object.keys(result.document.building?.elements ?? {})).toEqual(Object.keys(doc.building?.elements ?? {}));
  });

  it('moving it, changing width, tread and walkline keeps the other inputs', () => {
    const doc = withWinder();
    const moved = ok(doc, 'update_radial_stair', {
      id: 'radialStair-1',
      start: [100, 200, 0],
      angle: 0.5,
      turn: 'right',
      width: 900,
      walklineOffset: 450,
      going: 300,
      stringerProfile: 'UPN240',
      tread: { kind: 'checker_plate', thickness: 6 },
    }).document;
    const stair = stairOf(moved, 'radialStair-1');
    expect(stair.start).toEqual([100, 200, 0]);
    expect([stair.turn, stair.width, stair.profile]).toEqual(['right', 900, 'UPN240']);
    expect(stair.tread).toEqual({ kind: 'checker_plate', thickness: 6 });
    expect(stair.winder).toEqual({ going: 300, straightTreads: 3, winders: 3, walklineOffset: 450 });
    expect(stair.riserCount).toBe(17);
  });

  it('refuses by name and changes nothing: spiral fields, no straight tread left, a bad walkline, unknown id, unknown profile, legacy winder', () => {
    const doc = withWinder();
    expectRefusal(doc, 'update_radial_stair', { id: 'radialStair-1', outerRadius: 1000 }, 'STA_INVALID_GEOMETRY', 'outerRadius');
    expectRefusal(doc, 'update_radial_stair', { id: 'radialStair-1', straightTreads: 14 }, 'STA_INVALID_GEOMETRY', 'straightTreads');
    expectRefusal(doc, 'update_radial_stair', { id: 'radialStair-1', walklineOffset: 5000 }, 'STA_INVALID_GEOMETRY', 'walklineOffset');
    expectRefusal(doc, 'update_radial_stair', { id: 'radialStair-1', stringerProfile: 'NOPE' }, 'STA_INVALID_GEOMETRY', 'stringerProfile');
    expectRefusal(doc, 'update_radial_stair', { id: 'nope', rise: 2000 }, 'STA_UNKNOWN_ELEMENT', 'id');
    const legacy = structuredClone(doc);
    delete (legacy.building?.elements['radialStair-1'] as { winder?: unknown }).winder;
    expectRefusal(legacy, 'update_radial_stair', { id: 'radialStair-1', rise: 2400 }, 'STA_INVALID_GEOMETRY');
  });

  it('is a no-op without a field, is pure, leaves the previous document intact (undo) and replays to the same document', () => {
    const doc = withWinder();
    expectNoOp(execute(doc, 'update_radial_stair', { id: 'radialStair-1' }), doc, 'no field given');
    expectPure(doc, () => execute(doc, 'update_radial_stair', { id: 'radialStair-1', rise: 2400 }));
    const edited = apply(doc, 'update_radial_stair', { id: 'radialStair-1', rise: 2400 });
    const replayed = execute(edited, 'replay_history', {}).document;
    expect(stairOf(replayed, 'radialStair-1')).toEqual(stairOf(edited, 'radialStair-1'));
    expect(stairOf(doc, 'radialStair-1').riserCount).toBe(17);
  });
});

describe('update_radial_stair: spiral', () => {
  it('widens the stair to a 1000 mm outer radius and keeps the column', () => {
    const doc = withSpiral();
    const result = ok(doc, 'update_radial_stair', { id: 'radialStair-1', outerRadius: 1000, treadAngle: Math.PI / 6 });
    const stair = stairOf(result.document, 'radialStair-1');
    expect(stair.sector).toEqual({ innerRadius: 84.15, outerRadius: 1000, treadAngle: Math.PI / 6 });
    expect(stair.profile).toBe('CHS168.3x6.3');
    expect(stair.winder).toBeUndefined();
    expect(stair.plates).toHaveLength(16);
    expect(stair.width).toBeCloseTo(915.85, 6);
    const kg = data<{ treadAreaM2: number }>(doc, 'update_radial_stair', { id: 'radialStair-1', outerRadius: 1000 }).treadAreaM2;
    expect(kg).toBeCloseTo(16 * 0.5 * (1000 ** 2 - 84.15 ** 2) * (Math.PI / 8) * 1e-6, 2);
  });

  it('refuses winder fields, a non-CHS or too small a radius, and a spiral stored without its sector', () => {
    const doc = withSpiral();
    expectRefusal(doc, 'update_radial_stair', { id: 'radialStair-1', winders: 3 }, 'STA_INVALID_GEOMETRY', 'winders');
    expectRefusal(doc, 'update_radial_stair', { id: 'radialStair-1', columnProfile: 'UPN200' }, 'STA_INVALID_GEOMETRY', 'columnProfile');
    expectRefusal(doc, 'update_radial_stair', { id: 'radialStair-1', outerRadius: 50 }, 'STA_INVALID_GEOMETRY', 'outerRadius');
    const legacy = structuredClone(doc);
    delete (legacy.building?.elements['radialStair-1'] as { sector?: unknown }).sector;
    expectRefusal(legacy, 'update_radial_stair', { id: 'radialStair-1', outerRadius: 1000 }, 'STA_INVALID_GEOMETRY');
  });
});

describe('winder inputs on load', () => {
  it('validation names a broken winder field and a winder field on a spiral', () => {
    const winder = structuredClone(stairOf(withWinder(), 'radialStair-1')) as unknown as Record<string, unknown>;
    expect(radialStairErrors('k', winder)).toEqual([]);
    expect(radialStairErrors('k', { ...winder, winder: { going: 0, straightTreads: 3, winders: 3 } }).join()).toContain('winder must be');
    expect(radialStairErrors('k', { ...winder, winder: { going: 1, straightTreads: 3, winders: 3, walklineOffset: -1 } }).join()).toContain(
      'winder must be',
    );
    expect(radialStairErrors('k', { ...winder, form: 'spiral' }).join()).toContain('winder must be');
  });
});

describe('export_access_plan: winder and spiral symbols', () => {
  interface Plan {
    files: Array<{ content: string }>;
    counts: { stairs: number };
    primitives: number;
  }
  const plan = (doc: CadDocument): Plan => data<Plan>(doc, 'export_access_plan', {});

  it('draws one polygon per tread, the walk line with an arrowhead and "RS1 UP 17 R"', () => {
    const doc = withWinder();
    const answer = plan(doc);
    const svg = answer.files[0]?.content ?? '';
    expect(answer.counts.stairs).toBe(1);
    // 16 tread outlines + walk line + 2 arrowhead lines + 1 label
    expect(answer.primitives).toBe(16 + 1 + 2 + 1);
    expect(svg).toContain('RS1 UP 17 R');
    expect(svg.match(/<polygon\b/g)).toHaveLength(16);
  });

  it('a spiral counts as a stair and draws its sector treads', () => {
    const answer = plan(withSpiral());
    expect(answer.counts.stairs).toBe(1);
    expect(answer.primitives).toBe(16 + 1 + 2 + 1);
    expect(answer.files[0]?.content).toContain('RS1 UP 17 R');
  });

  it('follows an update (the symbol is read from the stored geometry) and is pure', () => {
    const doc = withWinder();
    expectPure(doc, () => plan(doc));
    const edited = apply(doc, 'update_radial_stair', { id: 'radialStair-1', rise: 2400, riserMax: 180 });
    expect(plan(edited).files[0]?.content).toContain('RS1 UP 14 R');
    expect(plan(edited).primitives).toBe(13 + 1 + 2 + 1);
  });

  it('a stair with no stored treads draws nothing for it', () => {
    const doc = structuredClone(withWinder());
    (doc.building?.elements['radialStair-1'] as { plates: unknown[] }).plates = [];
    expectRefusal(doc, 'export_access_plan', {}, 'STA_NOTHING_TO_DRAW');
  });
});

describe('follow-ups: twin on update, 2-riser spiral symbol, winder input relations', () => {
  it('moving stair B onto stair A is refused like a duplicate add; keeping its own place is fine', () => {
    let doc = withWinder();
    doc = apply(doc, 'add_winder_stair', { ...WINDER, start: [9000, 0, 0] });
    const refusal = expectRefusal(doc, 'update_radial_stair', { id: 'radialStair-2', start: [0, 0, 0] }, 'STA_INVALID_GEOMETRY');
    expect(refusal.summary).toContain('radialStair-1');
    ok(doc, 'update_radial_stair', { id: 'radialStair-2', going: 300 });
  });

  it('a 2-riser spiral has one tread: outline and label, no walk line', () => {
    const doc = apply(scene(), 'add_spiral_stair', { ...SPIRAL, rise: 300, riserMax: 150 });
    expect(stairOf(doc, 'radialStair-1').plates).toHaveLength(1);
    const answer = data<{ primitives: number; files: Array<{ content: string }> }>(doc, 'export_access_plan', {});
    expect(answer.primitives).toBe(2);
    expect(answer.files[0]?.content).not.toContain('<polyline');
  });

  it('load validation: straightTreads + winders must leave a second-flight tread, walklineOffset within the width', () => {
    const winder = structuredClone(stairOf(withWinder(), 'radialStair-1')) as unknown as Record<string, unknown>;
    const inputs = winder['winder'] as Record<string, unknown>;
    const errors = (patch: Record<string, unknown>): string[] => radialStairErrors('k', { ...winder, winder: { ...inputs, ...patch } });
    expect(errors({ winders: 16 }).join()).toContain('winder must be');
    expect(errors({ straightTreads: 13 })).toHaveLength(1);
    expect(errors({ winders: 12 })).toEqual([]);
    expect(errors({ walklineOffset: 5000 }).join()).toContain('winder must be');
    expect(errors({ walklineOffset: 800 })).toEqual([]);
  });
});
