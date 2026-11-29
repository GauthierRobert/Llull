/** RV-M4-FU: instance-array members in the selection (`<arrayId>#<index>`), nested instances in an array component. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { validateDocumentValues } from '@core/commands/persistence/validation';
import { componentSolids } from '@core/geometry/componentSolids';
import { instanceLocalCorners } from '@core/geometry/bounds';
import { isSelectableRef } from '@core/geometry/instanceArrays';
import { planScene } from '@core/geometry/renderPlan';
import { instanceMemberId, selectedEntityIds, selectedMemberCount } from '@core/model/instanceArray';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { apply } from '../helpers/commandAssertions';
import { expectPure } from '../helpers/expectNoOp';

function arrayDoc(): { doc: CadDocument; arrayId: string } {
  let doc = createEmptyDocument();
  doc = apply(doc, 'add_box', { size: [2, 2, 2], position: [0, 0, 0] });
  doc = apply(doc, 'create_component', { name: 'Bolt', entityIds: doc.order, componentId: 'bolt' });
  doc = apply(doc, 'add_instance_array', { componentId: 'bolt', counts: [3, 1, 1], step: [10, 0, 0] });
  return { doc, arrayId: Object.keys(doc.instanceArrays ?? {})[0] as string };
}

describe('set_selection with instance-array members', () => {
  it('selects, adds, toggles and removes member references; the order of ids is kept and the call is pure', () => {
    const { doc, arrayId } = arrayDoc();
    const [m0, m2] = [instanceMemberId(arrayId, 0), instanceMemberId(arrayId, 2)];
    const first = execute(doc, 'set_selection', { ids: [m0, m2] });
    expectPure(doc, () => execute(doc, 'set_selection', { ids: [m0, m2] }));
    expect(first.document.selection).toEqual([m0, m2]);
    expect(first.document.entities).toBe(doc.entities);
    const toggled = execute(first.document, 'set_selection', { ids: [m0], mode: 'toggle' }).document;
    expect(toggled.selection).toEqual([m2]);
    expect(execute(first.document, 'set_selection', { ids: [m2], mode: 'remove' }).document.selection).toEqual([m0]);
  });

  it('ignores and names a member reference out of range, of an unknown array, or malformed', () => {
    const { doc, arrayId } = arrayDoc();
    const bad = [instanceMemberId(arrayId, 3), 'ghost#0', `${arrayId}#-1`, `${arrayId}#`];
    const result = execute(doc, 'set_selection', { ids: [...bad, instanceMemberId(arrayId, 1)] });
    expect(result.document.selection).toEqual([instanceMemberId(arrayId, 1)]);
    for (const id of bad) expect(result.summary).toContain(id);
    const none = execute(doc, 'set_selection', { ids: bad });
    expect(none.document.selection).toEqual([]);
    expect(none.document).toBe(doc);
  });

  it('isSelectableRef: entity ids and valid member references', () => {
    const { doc, arrayId } = arrayDoc();
    expect(isSelectableRef(doc, doc.order[0] as string)).toBe(true);
    expect(isSelectableRef(doc, instanceMemberId(arrayId, 2))).toBe(true);
    expect(isSelectableRef(doc, instanceMemberId(arrayId, 3))).toBe(false);
    expect(isSelectableRef(createEmptyDocument(), 'a#0')).toBe(false);
  });

  it('measure_bounding_box useSelection measures the entities of a mixed selection and ignores the members', () => {
    const { doc, arrayId } = arrayDoc();
    const box = doc.order[0] as string;
    const selected = execute(doc, 'set_selection', { ids: [instanceMemberId(arrayId, 2), box] }).document;
    const mixed = execute(selected, 'measure_bounding_box', { useSelection: true });
    const whole = execute(doc, 'measure_bounding_box', { entityId: box });
    expect(mixed.data).toEqual(whole.data);
    expect(mixed.data).toMatchObject({ size: [2, 2, 2] });
  });

  it('measure_bounding_box useSelection over members only says so instead of "document is empty"', () => {
    const { doc, arrayId } = arrayDoc();
    const selected = execute(doc, 'set_selection', { ids: [instanceMemberId(arrayId, 0), instanceMemberId(arrayId, 1)] }).document;
    const result = execute(selected, 'measure_bounding_box', { useSelection: true });
    expect(result.summary).toContain('selection has no entities (2 instance-array members are not measured)');
    expect(result.document).toBe(selected);
  });

  it('selectedEntityIds drops member references only; selectedMemberCount counts them', () => {
    expect(selectedEntityIds(['box-1.1', 'arr#3', 'elem-1', 'a#01'], {})).toEqual(['box-1.1', 'elem-1', 'a#01']);
    expect(selectedMemberCount(['box-1.1', 'arr#3', 'x#0'], {})).toBe(2);
    // a real entity whose id looks like a member reference stays an entity
    expect(selectedEntityIds(['x#0', 'arr#3'], { 'x#0': {} })).toEqual(['x#0']);
    expect(selectedMemberCount(['x#0', 'arr#3'], { 'x#0': {} })).toBe(1);
  });

  it('malformed and out-of-range references never enter the selection and never throw', () => {
    const { doc, arrayId } = arrayDoc();
    for (const id of [`${arrayId}#01`, `${arrayId}#-1`, `${arrayId}#1e1`, `${arrayId}#99999999999`, `#0`, `${arrayId}#3`]) {
      const result = execute(doc, 'set_selection', { ids: [id] });
      expect(result.document.selection, id).toEqual([]);
      expect(result.summary, id).toContain(id);
    }
  });

  it('a document with a member in the selection saves and loads; a stale member reference is refused on load', () => {
    const { doc, arrayId } = arrayDoc();
    const selected = execute(doc, 'set_selection', { ids: [instanceMemberId(arrayId, 2)] }).document;
    expect(deserializeDocument(serializeDocument(selected)).selection).toEqual([instanceMemberId(arrayId, 2)]);
    const raw = JSON.parse(serializeDocument(selected)).document as Record<string, unknown>;
    expect(validateDocumentValues(raw)).toEqual([]);
    expect(validateDocumentValues({ ...raw, selection: [instanceMemberId(arrayId, 3)] }).join('\n')).toContain('selection');
    expect(validateDocumentValues({ ...raw, selection: ['ghost#0'] }).join('\n')).toContain('selection');
  });
});

describe('nested instances inside an array component', () => {
  function nestedDoc(): { doc: CadDocument; arrayId: string } {
    let doc = createEmptyDocument();
    doc = apply(doc, 'add_box', { size: [2, 2, 2], position: [0, 0, 0] });
    doc = apply(doc, 'create_component', { name: 'Leaf', entityIds: doc.order, componentId: 'leaf' });
    doc = apply(doc, 'insert_instance', { componentId: 'leaf', position: [5, 0, 0] });
    const inst = doc.order[doc.order.length - 1] as string;
    doc = apply(doc, 'add_box', { size: [1, 1, 1], position: [0, 5, 0] });
    doc = apply(doc, 'create_component', {
      name: 'Pair',
      entityIds: [inst, doc.order[doc.order.length - 1] as string],
      componentId: 'pair',
    });
    doc = apply(doc, 'add_instance_array', { componentId: 'pair', counts: [2, 1, 1], step: [50, 0, 0] });
    return { doc, arrayId: Object.keys(doc.instanceArrays ?? {})[0] as string };
  }

  it('componentSolids bakes the nested instance into a solid placed in the component frame, with its material', () => {
    const { doc } = nestedDoc();
    const solids = componentSolids(doc, 'pair');
    expect(solids).toHaveLength(2);
    expect(solids.map((s) => s.kind).sort()).toEqual(['box', 'box']);
    expect(solids.some((s) => s.id.startsWith('expanded::') && s.position[0] === 5)).toBe(true);
  });

  it('counts, bounds and planScene include the nested content; a missing component yields no solids', () => {
    const { doc, arrayId } = nestedDoc();
    expect(instanceLocalCorners(doc, 'pair').some((c) => c[0] >= 6)).toBe(true);
    const plan = planScene(doc);
    expect(plan.instances.filter((i) => i.id.startsWith(`${arrayId}#`))).toHaveLength(2);
    expect(componentSolids(doc, 'nope')).toEqual([]);
  });

  it('a 2D child is skipped, and a nested instance material fills only the solids without one', () => {
    const { doc } = nestedDoc();
    const pair = doc.components['pair'];
    if (pair === undefined) throw new Error('no pair');
    const nestedId = pair.order.find((id) => pair.entities[id]?.kind === 'instance') as string;
    const nested = pair.entities[nestedId];
    if (nested === undefined) throw new Error('no instance');
    const withLine = apply(doc, 'draw_polyline', {
      points: [
        [0, 0],
        [1, 1],
      ],
    });
    const lineId = withLine.order[withLine.order.length - 1] as string;
    const line = withLine.entities[lineId];
    if (line === undefined) throw new Error('no line');
    const leaf = doc.components['leaf'];
    const painted: CadDocument = {
      ...doc,
      components: {
        ...doc.components,
        leaf:
          leaf === undefined
            ? (undefined as never)
            : {
                ...leaf,
                entities: {
                  ...leaf.entities,
                  ...Object.fromEntries(leaf.order.map((id) => [id, { ...leaf.entities[id]!, materialId: 'own' }])),
                },
              },
        pair: {
          ...pair,
          entities: { ...pair.entities, [nestedId]: { ...nested, materialId: 'steel' }, [lineId]: line },
          order: [...pair.order, lineId],
        },
      },
    };
    const solids = componentSolids(painted, 'pair');
    expect(solids).toHaveLength(2);
    expect(solids.find((s) => s.id.startsWith('expanded::'))?.materialId).toBe('own');
    const unpainted: CadDocument = {
      ...painted,
      components: {
        ...painted.components,
        leaf: {
          ...leaf!,
          entities: Object.fromEntries(leaf!.order.map((id) => [id, { ...leaf!.entities[id]!, materialId: undefined as never }])),
        },
      },
    };
    const plain = componentSolids(unpainted, 'pair').find((s) => s.id.startsWith('expanded::'));
    expect(plain?.materialId).toBe('steel');
  });

  it('a component that contains itself terminates', () => {
    const { doc } = nestedDoc();
    const pair = doc.components['pair'];
    if (pair === undefined) throw new Error('no pair');
    const cyclic: CadDocument = {
      ...doc,
      components: {
        ...doc.components,
        pair: {
          ...pair,
          entities: {
            ...pair.entities,
            self: {
              id: 'self',
              kind: 'instance',
              componentId: 'pair',
              position: [0, 0, 0],
              rotation: [0, 0, 0],
              layerId: 'layer-default',
              color: '#fff',
            },
          },
          order: [...pair.order, 'self'],
        },
      },
    };
    expect(componentSolids(cyclic, 'pair').length).toBeGreaterThan(0);
  });
});
