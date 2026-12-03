/** Regression tests of the structure audit review (S3P-STR-01 / 06 / 07 / 17): load robustness, centre-line users, lifecycle of footing groups, design follow-through. */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { buildingErrors } from '@aec/building/validate';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { FootingElement, SlabElement, SteelMemberElement } from '@aec/building/types';
import { memberCentre } from '@aec/steel/cardinal';
import { findProfile } from '@aec/steel/profiles';
import { apply, data } from '../../helpers/commandAssertions';
import { expectNoOp } from '../../helpers/expectNoOp';
import { portalHall } from '../../helpers/portalHall';
import { rawBuilding } from './elementEdits';

const mm = (): CadDocument => apply(createEmptyDocument(), 'set_units', { units: 'mm' });
const el = <T>(doc: CadDocument, id: string): T => doc.building?.elements[id] as unknown as T;
const bbox = (doc: CadDocument, id: string): { min: number[]; max: number[] } => {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const entityId of el<{ entityIds: string[] }>(doc, id).entityIds) {
    const positions = (doc.entities[entityId] as unknown as { mesh?: { positions: number[] } }).mesh?.positions ?? [];
    for (let k = 0; k < positions.length; k += 3)
      for (const axis of [0, 1, 2]) {
        min[axis] = Math.min(min[axis] as number, positions[k + axis] as number);
        max[axis] = Math.max(max[axis] as number, positions[k + axis] as number);
      }
  }
  return { min, max };
};

describe('load validation never throws on malformed layers', () => {
  it('a null / number / array layer is a named error for slabs and walls, on buildingErrors and on deserialize', () => {
    const slab = apply(mm(), 'add_slab', {
      boundary: [
        [0, 0],
        [1000, 0],
        [1000, 1000],
        [0, 1000],
      ],
      layers: [{ material: 'c', thickness: 200 }],
    });
    const wall = apply(mm(), 'draw_walls', {
      points: [
        [0, 0],
        [4000, 0],
      ],
    });
    const walled = apply(wall, 'set_wall_layers', { wallIds: ['wall-1'], layers: [{ material: 'c', thickness: 200 }] });
    for (const bad of [[null], [undefined], [1], [[]], ['x']]) {
      const brokenSlab = rawBuilding(slab);
      (brokenSlab.elements['slab-1'] as Record<string, unknown>)['layers'] = bad;
      expect(() => buildingErrors(brokenSlab)).not.toThrow();
      expect(buildingErrors(brokenSlab)[0]).toMatch(/each layer must be an object|layers must be/);
      const brokenWall = rawBuilding(walled);
      (brokenWall.elements['wall-1'] as Record<string, unknown>)['layers'] = bad;
      expect(() => buildingErrors(brokenWall)).not.toThrow();
      expect(buildingErrors(brokenWall)[0]).toMatch(/each layer must be an object|layers must be/);
      expect(() => deserializeDocument(serializeDocument({ ...slab, building: brokenSlab as never }))).toThrow(
        /load_document: document contains invalid values/,
      );
    }
  });
});

describe('column foot of a column with a cardinal point', () => {
  const column = (): CadDocument => {
    let doc = apply(mm(), 'add_level', { name: 'G', elevation: 0, height: 4000, makeActive: true });
    doc = apply(doc, 'add_steel_member', { profile: 'HEB300', role: 'column', start: [0, 0, 0], end: [0, 0, 4000], cardinalPoint: 1 });
    return doc;
  };
  it('pads, plinths and base plates stand under the section centre line, not the axis', () => {
    const doc = column();
    const foot = memberCentre(doc, el<SteelMemberElement>(doc, 'member-1')).start;
    expect(Math.abs(foot[0]) + Math.abs(foot[1])).toBeGreaterThan(100);
    const combined = apply(doc, 'add_footing', { columnIds: ['member-1'], plinthHeight: 200, grout: 30 });
    const footing = el<FootingElement>(combined, 'footing-1');
    expect(footing.location[0]).toBeCloseTo(foot[0], 6);
    expect(footing.location[1]).toBeCloseTo(foot[1], 6);
    expect(footing.combined?.feet[0]).toEqual([foot[0], foot[1]]);
    const underColumns = apply(doc, 'add_footing', { underColumns: true, plinthHeight: 200 });
    expect(el<FootingElement>(underColumns, 'footing-1').location[0]).toBeCloseTo(foot[0], 6);
    const plinth = underColumns.entities[el<FootingElement>(underColumns, 'footing-1').entityIds[1] as string] as unknown as {
      position: number[];
    };
    expect(plinth.position[0]).toBeCloseTo(foot[0], 6);
    const plated = apply(underColumns, 'add_base_plates', {});
    expect(Object.values(plated.building?.elements ?? {}).some((element) => element.category === 'plate')).toBe(true);
  });
});

describe('keepTopOfSteel with a cardinal point change', () => {
  it('keeps the top of steel when only the cardinal point changes, and when profile and cardinal point change together', () => {
    const doc = apply(mm(), 'add_steel_member', { profile: 'IPE400', start: [0, 0, 3000], end: [6000, 0, 3000] });
    const top = bbox(doc, 'member-1').max[2] as number;
    const toEight = apply(doc, 'update_steel_member', { memberId: 'member-1', cardinalPoint: 8, keepTopOfSteel: true });
    expect(bbox(toEight, 'member-1').max[2]).toBeCloseTo(top, 6);
    expect(el<SteelMemberElement>(toEight, 'member-1').start[2]).toBeCloseTo(3000 + 200, 6);
    const both = apply(doc, 'update_steel_member', { memberId: 'member-1', profile: 'IPE450', cardinalPoint: 8, keepTopOfSteel: true });
    expect(bbox(both, 'member-1').max[2]).toBeCloseTo(top, 6);
    const back = apply(toEight, 'update_steel_member', { memberId: 'member-1', cardinalPoint: 2, profile: 'IPE300', keepTopOfSteel: true });
    expect(bbox(back, 'member-1').max[2]).toBeCloseTo(top, 6);
  });
});

describe('lifecycle of combined footings and member-edge slabs', () => {
  const frame = (): CadDocument => {
    let doc = apply(mm(), 'add_level', { name: 'G', elevation: 0, height: 4000, makeActive: false });
    doc = apply(doc, 'add_level', { name: 'U', elevation: 4000, height: 4000, makeActive: false });
    doc = apply(doc, 'add_steel_member', { profile: 'HEB200', role: 'column', start: [0, 0, 0], end: [0, 0, 4000], levelId: 'level-1' });
    doc = apply(doc, 'add_steel_member', {
      profile: 'HEB200',
      role: 'column',
      start: [3000, 0, 0],
      end: [3000, 0, 4000],
      levelId: 'level-1',
    });
    return apply(doc, 'add_footing', { columnIds: ['member-1', 'member-2'], levelId: 'level-1' });
  };

  it('moving a combined footing alone detaches it from its columns (no snap-back); with its columns it keeps following them', () => {
    const doc = frame();
    const alone = apply(doc, 'move_building_element', { elementIds: ['footing-1'], delta: [500, 0] });
    expect(el<FootingElement>(alone, 'footing-1').combined).toBeUndefined();
    expect(el<FootingElement>(alone, 'footing-1').location).toEqual([2000, 0]);
    const after = apply(alone, 'update_steel_member', { memberId: 'member-1', start: [0, 100, 0], end: [0, 100, 4000] });
    expect(el<FootingElement>(after, 'footing-1').location).toEqual([2000, 0]);
    const together = apply(doc, 'move_building_element', { elementIds: ['footing-1', 'member-1', 'member-2'], delta: [500, 0] });
    expect(el<FootingElement>(together, 'footing-1').combined?.feet).toEqual([
      [500, 0],
      [3500, 0],
    ]);
    expect(el<FootingElement>(together, 'footing-1').location).toEqual([2000, 0]);
  });

  it('copy_level_elements remaps the combined footing and member-edge slabs to the copied members, and releases them when a member is not copied', () => {
    let doc = frame();
    doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 0], end: [3000, 0, 0], levelId: 'level-1' });
    doc = apply(doc, 'add_slab_by_boundary', {
      edges: [
        { kind: 'member', memberId: 'member-3' },
        { kind: 'line', start: [3000, 0], end: [3000, 2000] },
        { kind: 'line', start: [3000, 2000], end: [0, 2000] },
        { kind: 'line', start: [0, 2000], end: [0, 0] },
      ],
      levelId: 'level-1',
    });
    const all = apply(doc, 'copy_level_elements', {
      sourceLevelId: 'level-1',
      targetLevelIds: ['level-2'],
      categories: ['member', 'footing', 'slab'],
    });
    const copies = Object.values(all.building?.elements ?? {}).filter((element) => 'levelId' in element && element.levelId === 'level-2');
    const footing = copies.find((element) => element.category === 'footing') as FootingElement;
    const members = copies.filter((element) => element.category === 'member').map((element) => element.id);
    expect(footing.combined?.columnIds.every((id) => members.includes(id))).toBe(true);
    expect(footing.combined?.columnIds).toHaveLength(2);
    const slab = copies.find((element) => element.category === 'slab') as SlabElement;
    expect(slab.edges?.[0]).toMatchObject({ kind: 'member' });
    expect(members).toContain((slab.edges?.[0] as { memberId: string }).memberId);
    const partial = apply(doc, 'copy_level_elements', {
      sourceLevelId: 'level-1',
      targetLevelIds: ['level-2'],
      categories: ['footing', 'slab'],
    });
    const free = Object.values(partial.building?.elements ?? {}).filter((element) => 'levelId' in element && element.levelId === 'level-2');
    expect((free.find((element) => element.category === 'footing') as FootingElement).combined).toBeUndefined();
    expect((free.find((element) => element.category === 'slab') as SlabElement).edges).toBeUndefined();
  });
});

describe('design_footings and combined footings', () => {
  it('a portal column pad that is a one-column combined footing keeps the designed size after an unrelated edit', () => {
    let doc: CadDocument = portalHall({ span: 24000, length: 30000 });
    const footings = Object.values(doc.building?.elements ?? {}).filter((element) => element.category === 'footing');
    doc = apply(doc, 'delete_building_element', { elementIds: footings.map((footing) => footing.id) });
    const column = Object.values(doc.building?.elements ?? {}).find(
      (element) => element.category === 'member' && element.role === 'column',
    ) as SteelMemberElement;
    doc = apply(doc, 'add_footing', { columnIds: [column.id] });
    const before = Object.values(doc.building?.elements ?? {}).find((element) => element.category === 'footing') as FootingElement;
    const designed = execute(doc, 'design_footings', { levelId: column.levelId, windPressure: 1.5, deadLoad: 1 } as never);
    const footing = Object.values(designed.document.building?.elements ?? {}).find(
      (element) => element.category === 'footing',
    ) as FootingElement;
    const later = apply(designed.document, 'add_level', { name: 'X', elevation: 90000, height: 3000 });
    const after = Object.values(later.building?.elements ?? {}).find((element) => element.category === 'footing') as FootingElement;
    expect([after.width, after.length, after.thickness]).toEqual([footing.width, footing.length, footing.thickness]);
    expect(footing.combined?.edge).toBeGreaterThan(300);
    expect(footing.width).toBeGreaterThan(before.width);
  });
});

describe('DSTV holes of a member with a cardinal point', () => {
  it('are measured from the section centre line: the end plate stays at the node, so the holes shift by exactly the offset of the section (half its width for point 4) and keep their position along the member', () => {
    const doc = portalHall({ span: 24000, length: 30000 }) as CadDocument;
    const eaves = Object.values(doc.building?.elements ?? {}).find(
      (element) => element.category === 'connection' && element.kind === 'eaves',
    ) as { otherId: string };
    const holes = (document: CadDocument): number[][] => {
      const files = data<{ files: Array<{ kind: string; mark: string; content: string }> }>(document, 'export_nc_files', {}).files;
      const mark = el<SteelMemberElement>(document, eaves.otherId).mark;
      const lines = files.find((file) => file.kind === 'member' && file.mark === mark)?.content.split('\n') ?? [];
      return lines.filter((line) => /^\s*[ouv]\s/.test(line)).map((line) => line.trim().split(/\s+/).slice(1).map(Number));
    };
    const before = holes(doc);
    const moved = apply(doc, 'update_steel_member', { memberId: eaves.otherId, cardinalPoint: 4 });
    const after = holes(moved);
    const width = findProfile(el<SteelMemberElement>(doc, eaves.otherId).profile)?.b ?? 0;
    // every written hole stays on the flange; the holes pushed off it are dropped and named in the warnings
    expect(after.length).toBeGreaterThan(0);
    expect(after.length).toBeLessThan(before.length);
    expect(after.every((hole) => (hole[1] as number) >= 0 && (hole[1] as number) <= width)).toBe(true);
    for (const hole of after) {
      const origin = before.find(
        (candidate) => candidate[0] === hole[0] && Math.abs((candidate[1] as number) - width / 2 - (hole[1] as number)) < 1e-6,
      );
      expect(origin).toBeDefined();
    }
    const exported = execute(moved, 'export_nc_files', {});
    const warnings = (exported.data as { warnings: string[] }).warnings;
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('fall outside the flange / web');
    expect(exported.summary).toContain('1 warning(s)');
    expect((execute(doc, 'export_nc_files', {}).data as { warnings: string[] }).warnings).toEqual([]);
    expectNoOp(execute(moved, 'update_steel_member', { memberId: eaves.otherId, cardinalPoint: 4 }), moved, 'nothing changed');
  });
});
