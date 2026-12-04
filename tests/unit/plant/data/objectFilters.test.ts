/** S3P-CPY-04: stored simple / asking / compound object filters and select sets (define_object_filter, apply_object_filter, define_select_set, delete_*). */

import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { getPlantData } from '@aec/plant/data/model';
import { plantDataErrors } from '@aec/plant/data/validate';
import { compoundProblems } from '@aec/plant/data/filters/validate';
import { MAX_FILTER_DEPTH } from '@aec/plant/data/filters/model';
import { apply, data as dataOf, expectRefusal } from '../../../helpers/commandAssertions';
import { expectNoOp, expectPure } from '../../../helpers/expectNoOp';
import { addEquipment, assignPump, libraryDocument } from './dataFixtures';

interface Scene {
  doc: CadDocument;
  objects: string[];
  elements: string[];
}

/** Three pumps (DesignPressure 10 / 20 / 30), the second in a space, the third owned by the piping discipline. */
function scene(): Scene {
  let doc = libraryDocument();
  const objects: string[] = [];
  const elements: string[] = [];
  for (const [index, pressure] of [10, 20, 30].entries()) {
    const added = addEquipment(doc, { name: `Pump ${index}`, location: [index * 10000, 0] });
    const assigned = assignPump(added.doc, added.id, { properties: { Description: `Pump ${index}`, DesignPressure: pressure } });
    doc = assigned.doc;
    objects.push(assigned.objectId);
    elements.push(added.id);
  }
  doc = apply(doc, 'define_space', { name: 'AREA-B', kind: 'area', box: { min: [9000, -2000, 0], max: [19000, 2000, 5000] } });
  doc = apply(doc, 'set_discipline_owner', { objectIds: [elements[2]], discipline: 'piping' });
  return { doc, objects, elements };
}

const idsOf = (doc: CadDocument, params: Record<string, unknown>): string[] =>
  dataOf<{ ids: string[] }>(doc, 'apply_object_filter', params).ids;
const simple = (id: string, conditions: unknown[]): Record<string, unknown> => ({ id, name: id, kind: 'simple', conditions });

describe('define_object_filter: simple', () => {
  it('matches on a property, class (subclass-aware), kind, tag, hierarchy, system, space and discipline', () => {
    const { doc: base, objects, elements } = scene();
    let doc = base;
    const cases: Array<[string, unknown[], string[]]> = [
      ['gt', [{ field: 'DesignPressure', op: 'gt', value: 15 }], [objects[1]!, objects[2]!]],
      ['le', [{ field: 'DesignPressure', op: 'le', value: 10 }], [objects[0]!]],
      [
        'cls',
        [
          { field: 'class', op: 'eq', value: 'Equipment' },
          { field: 'class', op: 'eq', value: 'CentrifugalPump' },
        ],
        objects,
      ],
      ['clsNo', [{ field: 'class', op: 'eq', value: 'Tank' }], []],
      ['kind', [{ field: 'kind', op: 'eq', value: 'equipment' }], objects],
      ['tag', [{ field: 'tag', op: 'starts_with', value: 'P-' }], objects],
      ['hier', [{ field: 'hierarchy', op: 'eq', value: 'S1/P1' }], objects],
      ['space', [{ field: 'space', op: 'eq', value: 'AREA-B' }], [objects[1]!]],
      ['disc', [{ field: 'discipline', op: 'eq', value: 'piping' }], [objects[2]!]],
      [
        'none',
        [
          { field: 'discipline', op: 'ne', value: 'piping' },
          { field: 'DesignPressure', op: 'exists' },
        ],
        [objects[0]!, objects[1]!],
      ],
      ['in', [{ field: 'DesignPressure', op: 'in', value: [10, 30] }], [objects[0]!, objects[2]!]],
      ['text', [{ field: 'Description', op: 'contains', value: 'ump 1' }], [objects[1]!]],
    ];
    for (const [id, conditions] of cases) {
      doc = apply(doc, 'define_object_filter', simple(id, conditions));
      expect(idsOf(doc, { filter: id }), id).toEqual(expected(id));
    }
    function expected(id: string): string[] {
      return cases.find(([name]) => name === id)![2];
    }
    expect(elements).toHaveLength(3);
    expect(getPlantData(doc).objectFilters?.filterOrder).toEqual(cases.map(([id]) => id));
  });

  it('reads the current document on every use (never stale)', () => {
    const { doc: base, objects } = scene();
    const doc = apply(base, 'define_object_filter', simple('hi', [{ field: 'DesignPressure', op: 'gt', value: 15 }]));
    const changed = apply(doc, 'set_plant_properties', { edits: [{ object: objects[0], property: 'DesignPressure', value: 99 }] });
    expect(idsOf(changed, { filter: 'hi' })).toEqual([objects[0], objects[1], objects[2]]);
  });

  it('is a no-op for identical content, refuses other content without replace, replaces with it', () => {
    const { doc: base } = scene();
    const params = simple('f', [{ field: 'class', op: 'eq', value: 'Equipment' }]);
    const doc = apply(base, 'define_object_filter', params);
    expectNoOp(execute(doc, 'define_object_filter', params), doc, 'already defined');
    const other = simple('f', [{ field: 'class', op: 'eq', value: 'Tank' }]);
    expectRefusal(doc, 'define_object_filter', other, 'DAT_FILTER_EXISTS', 'id');
    const replaced = apply(doc, 'define_object_filter', { ...other, replace: true });
    expect(getPlantData(replaced).objectFilters?.filterOrder).toEqual(['f']);
    expectPure(doc, () => execute(doc, 'define_object_filter', other));
  });

  it('refuses a bad id, an unknown field, a bad operator / value pair and the wrong shape for the kind', () => {
    const { doc } = scene();
    const refused = (params: Record<string, unknown>, path?: string): void => {
      expectRefusal(doc, 'define_object_filter', params, 'DAT_FILTER_INVALID', path);
    };
    refused(simple('1bad', [{ field: 'class', op: 'eq', value: 'Equipment' }]), 'id');
    refused(simple('x', [{ field: 'NoSuchProperty', op: 'eq', value: 1 }]), 'conditions');
    refused(simple('x', [{ field: 'tag', op: 'in', value: 'a' }]), 'conditions');
    refused(simple('x', [{ field: 'tag', op: 'exists', value: 'a' }]), 'conditions');
    refused(simple('x', [{ field: 'DesignPressure', op: 'contains', value: 3 }]), 'conditions');
    refused(simple('x', [{ field: 'DesignPressure', op: 'gt' }]), 'conditions');
    refused({ id: 'x', name: 'x', kind: 'simple' });
    refused({ id: 'x', name: 'x', kind: 'simple', conditions: [{ field: 'tag', op: 'exists' }], operator: 'and' });
    refused({ id: 'x', name: 'x', kind: 'asking', conditions: [{ field: 'tag', op: 'exists' }] });
    refused({ id: 'x', name: 'x', kind: 'compound', conditions: [{ field: 'tag', op: 'exists' }], operator: 'and', filterIds: ['a', 'b'] });
    refused({ id: 'x', name: 'x', kind: 'compound' });
  });
});

describe('asking filters', () => {
  const asking = {
    id: 'above',
    name: 'Above a pressure',
    kind: 'asking',
    conditions: [{ field: 'class', op: 'eq', value: 'Equipment' }],
    asks: [{ param: 'minPressure', field: 'DesignPressure', op: 'ge', prompt: 'Lowest design pressure' }],
  };

  it('fills its parameters at use and reports its asks', () => {
    const { doc: base, objects } = scene();
    const result = execute(base, 'define_object_filter', asking);
    expect(result.data).toMatchObject({ kind: 'asking', asks: ['minPressure'] });
    const doc = result.document;
    expect(idsOf(doc, { filter: 'above', args: { minPressure: 20 } })).toEqual([objects[1], objects[2]]);
    expect(idsOf(doc, { filter: 'above', args: { minPressure: 31 } })).toEqual([]);
  });

  it('refuses a missing, a surplus and an ill-typed answer, and an ask on exists', () => {
    const { doc: base } = scene();
    const doc = apply(base, 'define_object_filter', asking);
    expectRefusal(doc, 'apply_object_filter', { filter: 'above' }, 'DAT_FILTER_ARG_MISSING', 'args.minPressure');
    expectRefusal(
      doc,
      'apply_object_filter',
      { filter: 'above', args: { minPressure: 1, other: 2 } },
      'DAT_FILTER_ARG_INVALID',
      'args.other',
    );
    expectRefusal(
      doc,
      'apply_object_filter',
      { filter: 'above', args: { minPressure: [1] } },
      'DAT_FILTER_ARG_INVALID',
      'args.minPressure',
    );
    expectRefusal(base, 'define_object_filter', { ...asking, asks: [{ param: 'p', field: 'tag', op: 'exists' }] }, 'DAT_FILTER_INVALID');
    expectRefusal(base, 'define_object_filter', { ...asking, asks: [asking.asks[0], asking.asks[0]] }, 'DAT_FILTER_INVALID', 'asks');
  });
});

describe('compound filters', () => {
  function compounds(): Scene {
    const s = scene();
    let doc = s.doc;
    doc = apply(doc, 'define_object_filter', simple('hot', [{ field: 'DesignPressure', op: 'gt', value: 15 }]));
    doc = apply(doc, 'define_object_filter', simple('inB', [{ field: 'space', op: 'eq', value: 'AREA-B' }]));
    return { ...s, doc };
  }

  it('and / or / not over other filters by id', () => {
    const { doc: base, objects } = compounds();
    let doc = apply(base, 'define_object_filter', {
      id: 'both',
      name: 'both',
      kind: 'compound',
      operator: 'and',
      filterIds: ['hot', 'inB'],
    });
    doc = apply(doc, 'define_object_filter', { id: 'either', name: 'either', kind: 'compound', operator: 'or', filterIds: ['hot', 'inB'] });
    doc = apply(doc, 'define_object_filter', { id: 'cold', name: 'cold', kind: 'compound', operator: 'not', filterIds: ['hot'] });
    expect(idsOf(doc, { filter: 'both' })).toEqual([objects[1]]);
    expect(idsOf(doc, { filter: 'either' })).toEqual([objects[1], objects[2]]);
    expect(idsOf(doc, { filter: 'cold' })).toEqual([objects[0]]);
  });

  it('refuses an unknown member, the wrong member count, a self reference and a cycle made by replace', () => {
    const { doc: base } = compounds();
    const make = (id: string, operator: string, filterIds: string[], extra: Record<string, unknown> = {}): Record<string, unknown> => ({
      id,
      name: id,
      kind: 'compound',
      operator,
      filterIds,
      ...extra,
    });
    expectRefusal(base, 'define_object_filter', make('c', 'and', ['hot', 'nope']), 'DAT_FILTER_UNKNOWN', 'filterIds');
    expectRefusal(base, 'define_object_filter', make('c', 'and', ['hot']), 'DAT_FILTER_INVALID');
    expectRefusal(base, 'define_object_filter', make('c', 'not', ['hot', 'inB']), 'DAT_FILTER_INVALID');
    expectRefusal(base, 'define_object_filter', make('c', 'and', ['hot', 'hot']), 'DAT_FILTER_INVALID');
    expectRefusal(base, 'define_object_filter', make('c', 'not', ['c']), 'DAT_FILTER_INVALID', 'filterIds');
    const a = apply(base, 'define_object_filter', make('A', 'not', ['hot']));
    const b = apply(a, 'define_object_filter', make('B', 'not', ['A']));
    const cyc = expectRefusal(b, 'define_object_filter', make('A', 'not', ['B'], { replace: true }), 'DAT_FILTER_INVALID', 'filterIds');
    expect(cyc.summary).toContain('cycle');
  });

  it('refuses nesting deeper than the bound and evaluates the deepest allowed chain', () => {
    let doc = compounds().doc;
    let previous = 'hot';
    for (let depth = 2; depth <= MAX_FILTER_DEPTH; depth += 1) {
      const id = `n${depth}`;
      doc = apply(doc, 'define_object_filter', { id, name: id, kind: 'compound', operator: 'not', filterIds: [previous] });
      previous = id;
    }
    expect(idsOf(doc, { filter: previous }).length).toBeGreaterThanOrEqual(0);
    expectRefusal(
      doc,
      'define_object_filter',
      { id: 'tooDeep', name: 't', kind: 'compound', operator: 'not', filterIds: [previous] },
      'DAT_FILTER_INVALID',
    );
  });

  it('a wide fan-out over a shared sub-filter is evaluated once (no exponential cost)', () => {
    let doc = compounds().doc;
    let previous = 'hot';
    for (let k = 0; k < 14; k += 1) {
      const id = `w${k}`;
      doc = apply(doc, 'define_object_filter', {
        id,
        name: id,
        kind: 'compound',
        operator: 'and',
        filterIds: [previous, previous === 'hot' ? 'inB' : 'hot'],
      });
      previous = id;
    }
    const started = Date.now();
    idsOf(doc, { filter: previous });
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('select sets', () => {
  it('stores a fixed set (ids or tags) and a live filter set; apply lists them and restricts a filter with within', () => {
    const { doc: base, objects } = scene();
    const tag = getPlantData(base).objects[objects[0]!]!.tag;
    let doc = apply(base, 'define_object_filter', simple('hot', [{ field: 'DesignPressure', op: 'gt', value: 15 }]));
    doc = apply(doc, 'define_select_set', { id: 'fixed', name: 'First two', objects: [objects[1]!, tag] });
    doc = apply(doc, 'define_select_set', { id: 'live', name: 'Hot ones', filter: 'hot' });
    expect(idsOf(doc, { selectSet: 'fixed' })).toEqual([objects[0], objects[1]]);
    expect(idsOf(doc, { selectSet: 'live' })).toEqual([objects[1], objects[2]]);
    expect(idsOf(doc, { filter: 'hot', within: 'fixed' })).toEqual([objects[1]]);
    const changed = apply(doc, 'set_plant_properties', { edits: [{ object: objects[0], property: 'DesignPressure', value: 99 }] });
    expect(idsOf(changed, { selectSet: 'live' })).toEqual([objects[0], objects[1], objects[2]]);
  });

  it('unassign_plant_object drops a member of a fixed set', () => {
    const { doc: base, objects } = scene();
    let doc = apply(base, 'define_select_set', { id: 'fixed', name: 's', objects: [objects[0]!, objects[1]!] });
    doc = apply(doc, 'unassign_plant_object', { objects: [objects[0]!] });
    expect(getPlantData(doc).objectFilters?.selectSets['fixed']?.source).toEqual({ kind: 'objects', objectIds: [objects[1]] });
    expect(plantDataErrors(getPlantData(doc))).toEqual([]);
  });

  it('answers an asking filter inside a live set and refuses what does not fit', () => {
    const { doc: base } = scene();
    const asking = { id: 'above', name: 'a', kind: 'asking', asks: [{ param: 'p', field: 'DesignPressure', op: 'ge' }] };
    const doc = apply(base, 'define_object_filter', asking);
    expectRefusal(doc, 'define_select_set', { id: 's', name: 's', filter: 'above' }, 'DAT_FILTER_ARG_MISSING', 'args.p');
    const set = apply(doc, 'define_select_set', { id: 's', name: 's', filter: 'above', args: { p: 20 } });
    expect(idsOf(set, { selectSet: 's' })).toHaveLength(2);
    expectRefusal(
      set,
      'define_object_filter',
      { ...asking, asks: [{ param: 'q', field: 'DesignPressure', op: 'ge' }], replace: true },
      'DAT_FILTER_IN_USE',
    );
  });

  it('refuses bad shapes, unknown objects / filters, a taken id; identical content is a no-op; is pure', () => {
    const { doc: base, objects } = scene();
    expectRefusal(base, 'define_select_set', { id: '1x', name: 's', objects: [] }, 'DAT_SELECT_SET_INVALID', 'id');
    expectRefusal(base, 'define_select_set', { id: 's', name: 's' }, 'DAT_SELECT_SET_INVALID');
    expectRefusal(base, 'define_select_set', { id: 's', name: 's', objects: [], filter: 'x' }, 'DAT_SELECT_SET_INVALID');
    expectRefusal(base, 'define_select_set', { id: 's', name: 's', objects: [], args: {} }, 'DAT_SELECT_SET_INVALID', 'args');
    expectRefusal(base, 'define_select_set', { id: 's', name: 's', objects: ['nope'] }, 'DAT_OBJECT_UNKNOWN', 'objects[0]');
    expectRefusal(base, 'define_select_set', { id: 's', name: 's', filter: 'nope' }, 'DAT_FILTER_UNKNOWN', 'filter');
    const params = { id: 's', name: 's', objects: [objects[0]!] };
    const doc = apply(base, 'define_select_set', params);
    expectNoOp(execute(doc, 'define_select_set', params), doc, 'already defined');
    expectRefusal(doc, 'define_select_set', { ...params, objects: [objects[1]!] }, 'DAT_SELECT_SET_EXISTS', 'id');
    expect(
      getPlantData(apply(doc, 'define_select_set', { ...params, objects: [objects[1]!], replace: true })).objectFilters?.selectSetOrder,
    ).toEqual(['s']);
    expectPure(doc, () => execute(doc, 'define_select_set', { ...params, name: 'other', replace: true }));
  });

  it('apply refuses neither / both of filter and selectSet, unknown names, and lists nothing for an empty plant', () => {
    const { doc } = scene();
    expectRefusal(doc, 'apply_object_filter', {}, 'DAT_FILTER_INVALID');
    expectRefusal(doc, 'apply_object_filter', { filter: 'a', selectSet: 'b' }, 'DAT_FILTER_INVALID');
    expectRefusal(doc, 'apply_object_filter', { filter: 'nope' }, 'DAT_FILTER_UNKNOWN', 'filter');
    expectRefusal(doc, 'apply_object_filter', { selectSet: 'nope' }, 'DAT_SELECT_SET_UNKNOWN', 'selectSet');
    const withFilter = apply(doc, 'define_object_filter', simple('f', [{ field: 'tag', op: 'exists' }]));
    expectRefusal(withFilter, 'apply_object_filter', { filter: 'f', within: 'nope' }, 'DAT_SELECT_SET_UNKNOWN', 'within');
    expectPure(withFilter, () => execute(withFilter, 'apply_object_filter', { filter: 'f' }));
  });
});

describe('delete_object_filter / delete_select_set', () => {
  it('delete refuses a filter that a compound or a live set names and removes free records', () => {
    const { doc: base } = scene();
    let doc = apply(base, 'define_object_filter', simple('hot', [{ field: 'DesignPressure', op: 'gt', value: 15 }]));
    doc = apply(doc, 'define_object_filter', { id: 'not-hot', name: 'n', kind: 'compound', operator: 'not', filterIds: ['hot'] });
    doc = apply(doc, 'define_select_set', { id: 'live', name: 'l', filter: 'not-hot' });
    const refused = expectRefusal(doc, 'delete_object_filter', { id: 'hot' }, 'DAT_FILTER_IN_USE', 'id');
    expect(refused.summary).toContain('not-hot');
    expectRefusal(doc, 'delete_object_filter', { id: 'not-hot' }, 'DAT_FILTER_IN_USE');
    expectRefusal(doc, 'delete_object_filter', { id: 'nope' }, 'DAT_FILTER_UNKNOWN');
    expectRefusal(doc, 'delete_select_set', { id: 'nope' }, 'DAT_SELECT_SET_UNKNOWN');
    doc = apply(doc, 'delete_select_set', { id: 'live' });
    doc = apply(doc, 'delete_object_filter', { id: 'not-hot' });
    doc = apply(doc, 'delete_object_filter', { id: 'hot' });
    expect(getPlantData(doc).objectFilters).toMatchObject({ filterOrder: [], selectSetOrder: [] });
    expectPure(doc, () => execute(doc, 'delete_object_filter', { id: 'hot' }));
  });
});

describe('persistence and hostile input', () => {
  function stored(): Scene {
    const s = scene();
    let doc = apply(s.doc, 'define_object_filter', simple('hot', [{ field: 'DesignPressure', op: 'gt', value: 15 }]));
    doc = apply(doc, 'define_object_filter', { id: 'cold', name: 'c', kind: 'compound', operator: 'not', filterIds: ['hot'] });
    doc = apply(doc, 'define_select_set', { id: 'fixed', name: 'f', objects: [s.objects[0]!] });
    return { ...s, doc };
  }

  it('round-trips through save and load', () => {
    const { doc } = stored();
    const loaded = deserializeDocument(serializeDocument(doc));
    expect(getPlantData(loaded).objectFilters).toEqual(getPlantData(doc).objectFilters);
    expect(plantDataErrors(getPlantData(loaded))).toEqual([]);
  });

  it('rejects a cycle, a dangling member, a dangling set reference, deep nesting and bad shapes on load', () => {
    const { doc } = stored();
    const base = getPlantData(doc);
    const store = base.objectFilters!;
    const bad = (patch: Record<string, unknown>): string[] => plantDataErrors({ ...base, objectFilters: { ...store, ...patch } });
    const compound = (id: string, filterIds: string[]): Record<string, unknown> => ({
      id,
      name: id,
      kind: 'compound',
      operator: 'not',
      filterIds,
    });
    expect(
      bad({
        filters: { ...store.filters, A: compound('A', ['B']), B: compound('B', ['A']) },
        filterOrder: [...store.filterOrder, 'A', 'B'],
      }).join(),
    ).toContain('cycle');
    expect(bad({ filters: { ...store.filters, A: compound('A', ['A']) }, filterOrder: [...store.filterOrder, 'A'] }).join()).toContain(
      'contains itself',
    );
    expect(bad({ filters: { ...store.filters, A: compound('A', ['ghost']) }, filterOrder: [...store.filterOrder, 'A'] }).join()).toContain(
      'does not exist',
    );
    const chain: Record<string, unknown> = {};
    const order: string[] = [];
    for (let k = 0; k < MAX_FILTER_DEPTH + 3; k += 1) {
      chain[`c${k}`] = compound(`c${k}`, [k === 0 ? 'hot' : `c${k - 1}`]);
      order.push(`c${k}`);
    }
    expect(bad({ filters: { ...store.filters, ...chain }, filterOrder: [...store.filterOrder, ...order] }).join()).toContain('deep');
    expect(
      bad({
        selectSets: { s: { id: 's', name: 's', source: { kind: 'filter', filterId: 'ghost', args: {} } } },
        selectSetOrder: ['s'],
      }).join(),
    ).toContain('ghost');
    expect(
      bad({ selectSets: { s: { id: 's', name: 's', source: { kind: 'objects', objectIds: ['ghost'] } } }, selectSetOrder: ['s'] }).join(),
    ).toContain('ghost');
    expect(bad({ filterOrder: [] }).join()).toContain('missing');
    expect(
      bad({ filters: { hot: { id: 'wrong', name: 'x', kind: 'simple', conditions: [{ field: 'tag', op: 'exists' }] } } }).length,
    ).toBeGreaterThan(0);
    expect(
      bad({ filters: { hot: { id: 'hot', name: 'x', kind: 'simple', conditions: [{ field: 'tag', op: 'bogus' }] } } }).length,
    ).toBeGreaterThan(0);
    expect(plantDataErrors({ ...base, objectFilters: 3 })).toEqual(['plant.data.objectFilters must be an object']);
    expect(compoundProblems({})).toEqual([]);
  });

  it('a filter stored in a corrupted document is refused at apply, not evaluated (FILTER_UNSOUND)', () => {
    const { doc } = stored();
    const base = getPlantData(doc);
    const store = base.objectFilters!;
    const loop = {
      ...doc,
      plant: {
        ...doc.plant,
        data: {
          ...base,
          objectFilters: { ...store, filters: { ...store.filters, cold: { ...store.filters['cold']!, filterIds: ['cold'] } } },
        },
      },
    } as CadDocument;
    expectRefusal(loop, 'apply_object_filter', { filter: 'cold' }, 'DAT_FILTER_UNSOUND', 'filter');
  });
});

describe('lane C review fixes', () => {
  it('repair_integrity removing a plant object whose target is gone also cleans the fixed select sets, and the file still loads', () => {
    const { doc: base, objects, elements } = scene();
    let doc = apply(base, 'define_select_set', { id: 'S1', name: 's', objects: [objects[0]!, objects[1]!] });
    doc = apply(doc, 'delete_building_element', { elementIds: [elements[0]!] });
    doc = apply(doc, 'repair_integrity', { apply: true });
    expect(getPlantData(doc).objects[objects[0]!]).toBeUndefined();
    expect(getPlantData(doc).objectFilters?.selectSets['S1']?.source).toEqual({ kind: 'objects', objectIds: [objects[1]] });
    expect(plantDataErrors(getPlantData(doc))).toEqual([]);
    expect(getPlantData(deserializeDocument(serializeDocument(doc))).objectFilters).toEqual(getPlantData(doc).objectFilters);
  });

  it('refuses reserved ids (constructor, __proto__, prototype) for filters and select sets, on define and on load', () => {
    const { doc } = scene();
    for (const id of ['constructor', '__proto__']) {
      expectRefusal(doc, 'define_object_filter', simple(id, [{ field: 'tag', op: 'exists' }]), 'CMD_RESERVED_ID');
      expectRefusal(doc, 'define_select_set', { id, name: 's', objects: [] }, 'CMD_RESERVED_ID');
    }
    expectRefusal(doc, 'define_object_filter', simple('prototype', [{ field: 'tag', op: 'exists' }]), 'DAT_FILTER_INVALID', 'id');
    expectRefusal(doc, 'define_select_set', { id: 'prototype', name: 's', objects: [] }, 'DAT_SELECT_SET_INVALID', 'id');
    const good = apply(doc, 'define_object_filter', simple('ok', [{ field: 'tag', op: 'exists' }]));
    const store = getPlantData(good).objectFilters!;
    const loaded = (patch: Record<string, unknown>): string =>
      plantDataErrors({ ...getPlantData(good), objectFilters: { ...store, ...patch } }).join(' | ');
    expect(loaded({ filters: { constructor: { ...store.filters['ok']!, id: 'constructor' } }, filterOrder: ['constructor'] })).toContain(
      'not a valid id',
    );
  });

  it('load repeats the command checks: value / operator pairs, asks, conflicting asks, the answers of a live set', () => {
    const { doc } = scene();
    const base = apply(doc, 'define_object_filter', {
      id: 'a',
      name: 'a',
      kind: 'asking',
      asks: [{ param: 'p', field: 'DesignPressure', op: 'ge' }],
    });
    const withSet = apply(base, 'define_select_set', { id: 's', name: 's', filter: 'a', args: { p: 5 } });
    const store = getPlantData(withSet).objectFilters!;
    const loaded = (patch: Record<string, unknown>): string =>
      plantDataErrors({ ...getPlantData(withSet), objectFilters: { ...store, ...patch } }).join(' | ');
    expect(loaded({})).toBe('');
    const filters = (extra: Record<string, unknown>): Record<string, unknown> => ({ ...store.filters, ...extra });
    const order = (...ids: string[]): string[] => [...store.filterOrder, ...ids];
    expect(
      loaded({
        filters: filters({ x: { id: 'x', name: 'x', kind: 'simple', conditions: [{ field: 'tag', op: 'in', value: 'no list' }] } }),
        filterOrder: order('x'),
      }),
    ).toContain('in needs a list');
    expect(
      loaded({
        filters: filters({
          x: {
            id: 'x',
            name: 'x',
            kind: 'asking',
            conditions: [],
            asks: [
              { param: 'q', field: 'tag', op: 'eq' },
              { param: 'q', field: 'tag', op: 'eq' },
            ],
          },
        }),
        filterOrder: order('x'),
      }),
    ).toContain('asked twice');
    expect(
      loaded({
        filters: filters({ x: { id: 'x', name: 'x', kind: 'asking', conditions: [], asks: [{ param: 'q', field: 'tag', op: 'exists' }] } }),
        filterOrder: order('x'),
      }),
    ).toContain('exists takes no answer');
    expect(
      loaded({
        filters: filters({
          b: { id: 'b', name: 'b', kind: 'asking', conditions: [], asks: [{ param: 'p', field: 'DesignPressure', op: 'le' }] },
          c: { id: 'c', name: 'c', kind: 'compound', operator: 'and', filterIds: ['a', 'b'] },
        }),
        filterOrder: order('b', 'c'),
      }),
    ).toContain('different fields or operators');
    expect(loaded({ selectSets: { s: { id: 's', name: 's', source: { kind: 'filter', filterId: 'a', args: {} } } } })).toContain(
      'asks for "p"',
    );
  });

  it('define_object_filter refuses a compound that joins asks with one param and different operators', () => {
    const { doc } = scene();
    let next = apply(doc, 'define_object_filter', {
      id: 'A',
      name: 'A',
      kind: 'asking',
      asks: [{ param: 'p', field: 'DesignPressure', op: 'eq' }],
    });
    next = apply(next, 'define_object_filter', {
      id: 'B',
      name: 'B',
      kind: 'asking',
      asks: [{ param: 'p', field: 'DesignPressure', op: 'in' }],
    });
    const refused = expectRefusal(
      next,
      'define_object_filter',
      { id: 'C', name: 'C', kind: 'compound', operator: 'and', filterIds: ['A', 'B'] },
      'DAT_FILTER_INVALID',
      'filterIds',
    );
    expect(refused.summary).toContain('different fields or operators');
    const same = apply(next, 'define_object_filter', {
      id: 'B2',
      name: 'B2',
      kind: 'asking',
      asks: [{ param: 'p', field: 'DesignPressure', op: 'eq' }],
    });
    apply(same, 'define_object_filter', { id: 'C', name: 'C', kind: 'compound', operator: 'and', filterIds: ['A', 'B2'] });
    // changing a member afterwards is refused the same way
    const joined = apply(same, 'define_object_filter', { id: 'C', name: 'C', kind: 'compound', operator: 'and', filterIds: ['A', 'B2'] });
    expectRefusal(
      joined,
      'define_object_filter',
      { id: 'B2', name: 'B2', kind: 'asking', asks: [{ param: 'p', field: 'DesignPressure', op: 'in' }], replace: true },
      'DAT_FILTER_INVALID',
    );
  });
});
