import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { buildingErrors } from '@aec/building/validate';
import { xy } from '../../helpers/xy';
import { TYPE } from '../plant/structures/accessFixtures';

function wallDoc(): CadDocument {
  return execute(createEmptyDocument(), 'draw_walls', { points: xy(0, 0, 5000, 0), height: 3000 }).document;
}

describe('set_element_appearance', () => {
  it('stores the appearance on the element and puts it on the generated solids; is pure', () => {
    const doc = wallDoc();
    const before = JSON.stringify(doc);
    const result = execute(doc, 'set_element_appearance', { elementIds: ['wall-1'], appearance: 'painted', color: '#c9a227' });
    expect(JSON.stringify(doc)).toBe(before);
    expect(result.summary).toContain("Set appearance 'painted' #c9a227 on 1 element(s) (wall-1)");
    expect(result.affected[0]).toBe('wall-1');
    const element = result.document.building?.elements['wall-1'];
    expect(element?.appearance?.libraryId).toBe('painted');
    const solids = (element?.entityIds ?? []).map((id) => result.document.entities[id]);
    expect(solids.length).toBeGreaterThan(0);
    for (const solid of solids) expect(solid).toMatchObject({ appearance: { libraryId: 'painted' }, color: '#c9a227' });
    expect(result.document.order).toEqual(doc.order);
  });

  it('survives regeneration (an edit of the element) and null clears it', () => {
    const painted = execute(wallDoc(), 'set_element_appearance', { elementIds: ['wall-1'], appearance: 'concrete' }).document;
    const edited = execute(painted, 'move_building_element', { elementIds: ['wall-1'], delta: [10, 0] }).document;
    const id = edited.building?.elements['wall-1']?.entityIds[0] ?? '';
    expect(edited.entities[id]?.appearance?.libraryId).toBe('concrete');
    const cleared = execute(edited, 'set_element_appearance', { elementIds: ['wall-1'], appearance: null });
    expect(cleared.document.building?.elements['wall-1']?.appearance).toBeUndefined();
    expect(cleared.document.entities[id]?.appearance).toBeUndefined();
  });

  it('survives save / load', () => {
    const painted = execute(wallDoc(), 'set_element_appearance', { elementIds: ['wall-1'], appearance: 'concrete' }).document;
    const loaded = deserializeDocument(serializeDocument(painted));
    const id = loaded.building?.elements['wall-1']?.entityIds[0] ?? '';
    expect(loaded.entities[id]?.appearance?.libraryId).toBe('concrete');
  });

  it('keeps refusing apply_appearance on the derived solid', () => {
    const doc = wallDoc();
    const id = doc.building?.elements['wall-1']?.entityIds[0] ?? '';
    const result = execute(doc, 'apply_appearance', { appearance: 'steel', entityIds: [id] });
    expect(result.document).toBe(doc);
  });

  it('selects by category', () => {
    const doc = execute(wallDoc(), 'set_element_appearance', { categories: ['wall'], appearance: 'galvanised' }).document;
    expect(doc.building?.elements['wall-1']?.appearance?.libraryId).toBe('galvanised');
    const none = execute(doc, 'set_element_appearance', { categories: ['pipe'], appearance: 'steel' });
    expect(none.document).toBe(doc);
  });

  it('is accepted on pipe rack parts (assembly guard) and the rack stays current', () => {
    let doc = execute(createEmptyDocument(), 'set_units', { units: 'mm' }).document;
    doc = execute(doc, 'add_level', { name: 'Grade', elevation: 0, height: 7000 }).document;
    doc = execute(doc, 'add_pipe_rack', {
      origin: [0, 0],
      direction: [1, 0],
      length: 6000,
      bentSpacing: 3000,
      width: 3000,
      tiers: [2500],
      columnProfile: 'HEB200',
      tierBeamProfile: 'IPE200',
    }).document;
    const result = execute(doc, 'set_element_appearance', { categories: ['member'], appearance: 'painted', color: '#c9a227' });
    expect(result.summary).not.toContain('rejected');
    const members = Object.values(result.document.building?.elements ?? {}).filter((element) => element.category === 'member');
    expect(members.length).toBeGreaterThan(0);
    for (const member of members)
      for (const id of member.entityIds) expect(result.document.entities[id]?.appearance?.libraryId).toBe('painted');
    const again = execute(result.document, 'update_pipe_rack', { assemblyId: 'assembly-1', tierBeamProfile: 'IPE240' });
    expect(again.rejected).not.toBe(true);
    const regenerated = Object.values(again.document.building?.elements ?? {}).filter((element) => element.category === 'member');
    expect(regenerated.length).toBe(members.length);
    for (const member of regenerated) {
      expect(member.appearance).toEqual({ libraryId: 'painted', color: '#c9a227' });
      for (const id of member.entityIds) expect(again.document.entities[id]?.appearance?.libraryId).toBe('painted');
    }
  });

  it.each([
    [{ elementIds: ['nope'], appearance: 'steel' }, 'BLD_UNKNOWN_ELEMENT'],
    [{ elementIds: [], appearance: 'steel' }, 'BLD_UNKNOWN_ELEMENT'],
    [{ elementIds: ['wall-1'], appearance: 'unobtainium' }, 'APPEARANCE_NOT_FOUND'],
    [{ elementIds: ['wall-1'], appearance: 'steel', color: 'red' }, 'APPEARANCE_PARAM_INVALID'],
  ])('is a no-op for bad input %#', (params, text) => {
    const doc = wallDoc();
    const result = execute(doc, 'set_element_appearance', params);
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    expect(result.summary).toContain(text);
    expect(result.error?.code).toBe(text);
  });

  it('categories: [grid] gives grid lines no appearance (they are 2D) but stores it', () => {
    const doc = execute(wallDoc(), 'add_grid_line', { start: [0, 0], end: [5000, 0] }).document;
    const result = execute(doc, 'set_element_appearance', { categories: ['grid'], appearance: 'steel' });
    const grid = Object.values(result.document.building?.elements ?? {}).find((element) => element.category === 'grid');
    expect(grid?.appearance).toEqual({ libraryId: 'steel' });
    for (const id of grid?.entityIds ?? []) expect(result.document.entities[id]?.appearance).toBeUndefined();
    expect(result.summary).toContain('0 generated solid(s)');
  });

  it('rejects hostile stored appearances on load', () => {
    const painted = execute(wallDoc(), 'set_element_appearance', {
      elementIds: ['wall-1'],
      appearance: 'painted',
      color: '#c9a227',
    }).document;
    for (const bad of [
      'x',
      { libraryId: 'unobtainium' },
      { libraryId: 'steel', color: 'red' },
      { libraryId: 'steel', baseColor: { texture: 't' } },
      { baseColor: { value: 42 } },
      null,
    ]) {
      const file = JSON.parse(serializeDocument(painted)) as {
        document: { building: { elements: Record<string, Record<string, unknown>> } };
      };
      (file.document.building.elements['wall-1'] as Record<string, unknown>)['appearance'] = bad;
      expect(buildingErrors(file.document.building).join(' ')).toContain('building element wall-1: appearance');
    }
  });

  it('load_document refuses a file whose element carries a bad appearance (the validator is wired into loading)', () => {
    const painted = execute(wallDoc(), 'set_element_appearance', { elementIds: ['wall-1'], appearance: 'painted' }).document;
    const file = JSON.parse(serializeDocument(painted)) as {
      document: { building: { elements: Record<string, Record<string, unknown>> } };
    };
    (file.document.building.elements['wall-1'] as Record<string, unknown>)['appearance'] = { libraryId: 'unobtainium' };
    const empty = createEmptyDocument();
    const result = execute(empty, 'load_document', { json: JSON.stringify(file) });
    expect(result.document).toBe(empty);
    expect(result.summary).toContain('building element wall-1: appearance');
  });

  it('keeps part appearances through update_access_platform', () => {
    let doc = execute(createEmptyDocument(), 'set_units', { units: 'mm' }).document;
    doc = execute(doc, 'add_level', { name: 'Grade', elevation: 0, height: 4000 }).document;
    doc = execute(doc, 'add_access_platform', {
      bounds: [
        [0, 0],
        [6000, 3000],
      ],
      topOffset: 3000,
      gratingType: TYPE,
      bearingBarDirection: [1, 0],
      levelId: 'level-1',
    }).document;
    const parts = Object.values(doc.building?.elements ?? {}).filter(
      (element) => 'assemblyId' in element && element.assemblyId === 'assembly-1',
    );
    expect(parts.length).toBeGreaterThan(0);
    const painted = execute(doc, 'set_element_appearance', { elementIds: parts.map((part) => part.id), appearance: 'galvanised' });
    expect(painted.rejected).not.toBe(true);
    const again = execute(painted.document, 'update_access_platform', { assemblyId: 'assembly-1' });
    expect(again.rejected).not.toBe(true);
    const regenerated = Object.values(again.document.building?.elements ?? {}).filter(
      (element) => 'assemblyId' in element && element.assemblyId === 'assembly-1',
    );
    expect(regenerated.length).toBe(parts.length);
    for (const part of regenerated) expect(part.appearance).toEqual({ libraryId: 'galvanised' });
    const wearers = regenerated
      .flatMap((part) => part.entityIds)
      .filter((id) => again.document.entities[id]?.appearance?.libraryId === 'galvanised');
    expect(wearers.length).toBeGreaterThan(0);
  });
});
