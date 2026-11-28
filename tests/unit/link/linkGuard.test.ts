import { describe, it, expect } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { linkGuard } from '@core/commands/link/linkGuard';
import { expectNoOp } from '../../helpers/expectNoOp';
import { sourceDocument, sourceText } from '../../helpers/linkSource';

function linked(): { doc: CadDocument; linkId: string; componentId: string; instanceId: string } {
  const result = execute({ ...createEmptyDocument(), units: 'm' }, 'link_document', { name: 'Plant', text: sourceText(sourceDocument(2)) });
  return { doc: result.document, ...(result.data as { linkId: string; componentId: string; instanceId: string }) };
}

describe('LINK_READ_ONLY guard', () => {
  it('refuses deleting, exploding and re-componenting the link instance', () => {
    const l = linked();
    for (const [name, params] of [
      ['delete_entities', { ids: [l.instanceId] }],
      ['explode_instance', { id: l.instanceId }],
      ['create_component', { name: 'X', entityIds: [l.instanceId] }],
    ] as const) {
      const result = execute(l.doc, name, params);
      expect(result.rejected, name).toBe(true);
      expect(result.error?.code, name).toBe('LINK_READ_ONLY');
      expect(result.error?.remediation).toContain('unlink_document');
      expectNoOp(result, l.doc);
    }
  });

  it('refuses redefining a linked component', () => {
    const l = linked();
    const box = execute(l.doc, 'add_box', { size: [1, 1, 1] });
    const result = execute(box.document, 'create_component', {
      name: 'X',
      entityIds: box.affected,
      componentId: l.componentId,
      replace: true,
    });
    expect(result.error?.code).toBe('LINK_READ_ONLY');
    expect(result.error?.ids).toEqual([l.componentId]);
  });

  it('cannot reach members by id: a member is not a document entity', () => {
    const l = linked();
    const member = l.doc.components[l.componentId]!.order[0]!;
    for (const [name, params] of [
      ['move_entities', { ids: [member], delta: [1, 0, 0] }],
      ['delete_entities', { ids: [member] }],
      ['set_entity_color', { id: member, color: '#ff0000' }],
    ] as const) {
      const result = execute(l.doc, name, params);
      expect(result.document, name).toBe(l.doc);
      expect(result.affected, name).toEqual([]);
    }
  });

  it('allows moving and rotating the link instance and adding more instances', () => {
    const l = linked();
    const moved = execute(l.doc, 'move_entities', { ids: [l.instanceId], delta: [4, 0, 0] });
    expect(moved.rejected).toBeUndefined();
    expect(moved.affected).toEqual([l.instanceId]);
    const more = execute(moved.document, 'insert_instance', { componentId: l.componentId, position: [9, 0, 0] });
    expect(more.rejected).toBeUndefined();
    expect(more.document.links).toBe(l.doc.links);
  });

  it('judges the result document: member edits, link record edits and foreign components', () => {
    const l = linked();
    const check = (next: CadDocument, name = 'some_command'): ReturnType<typeof linkGuard.check> =>
      linkGuard.check(l.doc, next, name, { replaying: false });
    const component = l.doc.components[l.componentId]!;
    const memberId = component.order[0]!;
    const editedMember = {
      ...component,
      entities: { ...component.entities, [memberId]: { ...component.entities[memberId]!, color: '#000000' } },
    };
    expect(check({ ...l.doc, components: { ...l.doc.components, [l.componentId]: editedMember } })).toMatchObject({
      error: { code: 'LINK_READ_ONLY' },
    });
    const { [l.componentId]: _gone, ...rest } = l.doc.components;
    expect(check({ ...l.doc, components: rest })).toMatchObject({ error: { code: 'LINK_READ_ONLY' } });
    const link = l.doc.links![l.linkId]!;
    expect(check({ ...l.doc, links: { [l.linkId]: { ...link, name: 'renamed' } } })).toMatchObject({ error: { code: 'LINK_READ_ONLY' } });
    expect(check({ ...l.doc, linkOrder: [] })).toMatchObject({ error: { code: 'LINK_READ_ONLY' } });
    expect(
      check({
        ...l.doc,
        components: { ...l.doc.components, forged: { id: 'forged', name: 'f', entities: {}, order: [], linkId: l.linkId } },
      }),
    ).toMatchObject({ error: { code: 'LINK_READ_ONLY' } });
    const redirected = { ...l.doc.entities[l.instanceId]!, componentId: 'elsewhere' };
    expect(check({ ...l.doc, entities: { ...l.doc.entities, [l.instanceId]: redirected } })).toMatchObject({
      error: { code: 'LINK_READ_ONLY' },
    });
  });

  it('refuses a plain command that tags an existing ordinary component with a linkId', () => {
    const l = linked();
    const withComponent = execute(l.doc, 'add_box', { size: [1, 1, 1] });
    const ordinary = execute(withComponent.document, 'create_component', {
      name: 'Own',
      entityIds: withComponent.affected,
      componentId: 'own',
    });
    expect(ordinary.rejected).toBeUndefined();
    const tagged = { ...ordinary.document.components['own']!, linkId: l.linkId };
    const next = { ...ordinary.document, components: { ...ordinary.document.components, own: tagged } };
    expect(linkGuard.check(ordinary.document, next, 'some_command', { replaying: false })).toMatchObject({
      error: { code: 'LINK_READ_ONLY', ids: ['own'] },
    });
  });

  it('lets build_project run the link commands but still refuses edits and half removals', () => {
    const text = sourceText(sourceDocument(2));
    const plan = (actions: unknown[]): ReturnType<typeof execute> =>
      execute(createEmptyDocument(), 'build_project', {
        actions: [{ command: 'link_document', params: { name: 'P', text }, as: 'p' }, ...actions],
      });
    const built = plan([]);
    expect(built.rejected).toBeUndefined();
    expect(Object.keys(built.document.links ?? {})).toHaveLength(1);
    const linkId = built.document.linkOrder![0]!;
    const refreshed = execute(built.document, 'build_project', {
      actions: [{ command: 'refresh_link', params: { linkId, text: sourceText(sourceDocument(3)) } }],
    });
    expect(refreshed.rejected).toBeUndefined();
    const embedded = execute(built.document, 'build_project', { actions: [{ command: 'embed_link', params: { linkId } }] });
    expect(embedded.rejected).toBeUndefined();
    expect(embedded.document.links).toBeUndefined();
    const unlinked = execute(built.document, 'build_project', { actions: [{ command: 'unlink_document', params: { linkId } }] });
    expect(unlinked.document.entities).toEqual({});
    const instanceId = built.document.links![linkId]!.instanceId;
    const deleted = execute(built.document, 'build_project', { actions: [{ command: 'delete_entities', params: { ids: [instanceId] } }] });
    expect(deleted.error?.code ?? deleted.summary).toContain('LINK_READ_ONLY');
  });

  it('judges composed results link by link', () => {
    const l = linked();
    const check = (next: CadDocument): ReturnType<typeof linkGuard.check> =>
      linkGuard.check(l.doc, next, 'build_project', { replaying: false });
    const link = l.doc.links![l.linkId]!;
    const component = l.doc.components[l.componentId]!;
    const overridden = { ...l.doc, links: { [l.linkId]: { ...link, overrides: { visible: false } } } };
    expect(check(overridden)).toBeNull();
    expect(check({ ...l.doc, links: { [l.linkId]: { ...link, name: 'renamed' } } })).toMatchObject({ error: { code: 'LINK_READ_ONLY' } });
    const edited = {
      ...component,
      entities: { ...component.entities, [component.order[0]!]: { ...component.entities[component.order[0]!]!, color: '#000000' } },
    };
    expect(check({ ...l.doc, components: { ...l.doc.components, [l.componentId]: edited } })).toMatchObject({
      error: { code: 'LINK_READ_ONLY' },
    });
    const refreshed = {
      ...l.doc,
      components: { ...l.doc.components, [l.componentId]: edited },
      links: { [l.linkId]: { ...link, source: { ...link.source, key: 'f'.repeat(64) } } },
    };
    expect(check(refreshed)).toBeNull();
    const { links: _links, linkOrder: _order, ...withoutLinks } = l.doc;
    expect(check(withoutLinks)).toMatchObject({ error: { ids: [l.componentId] } });
    expect(check({ ...withoutLinks, components: {} })).toBeNull();
    const instance = l.doc.entities[l.instanceId]!;
    const { [l.instanceId]: _gone, ...entities } = l.doc.entities;
    expect(check({ ...l.doc, entities })).toMatchObject({ error: { code: 'LINK_READ_ONLY' } });
    expect(check({ ...l.doc, entities: { ...l.doc.entities, [l.instanceId]: { ...instance, name: 'moved' } } })).toBeNull();
    const forged = { ...l.doc.components, forged: { id: 'forged', name: 'f', entities: {}, order: [], linkId: 'nope' } };
    expect(check({ ...l.doc, components: forged })).toMatchObject({ error: { ids: ['forged'] } });
    const extra = { ...l.doc.components, extra: { id: 'extra', name: 'e', entities: {}, order: [], linkId: l.linkId } };
    expect(check({ ...l.doc, components: extra })).toMatchObject({ error: { ids: ['extra'] } });
  });

  it('exempts the link commands, whole-document replacements, history commands and replay', () => {
    const l = linked();
    const wiped = { ...l.doc, links: {}, components: {} };
    for (const name of ['link_document', 'unlink_document', 'load_document', 'clear_document', 'replay_history', 'squash_steps'])
      expect(linkGuard.check(l.doc, wiped, name, { replaying: false }), name).toBeNull();
    expect(linkGuard.check(l.doc, wiped, 'anything', { replaying: true })).toBeNull();
    expect(linkGuard.check(l.doc, wiped, 'anything')).not.toBeNull();
  });

  it('leaves documents without links alone', () => {
    const doc = createEmptyDocument();
    const next = execute(doc, 'add_box', { size: [1, 1, 1] });
    expect(next.rejected).toBeUndefined();
    expect(linkGuard.check(doc, next.document, 'add_box')).toBeNull();
  });

  it('undo-style restore: loading the pre-link document back is allowed', () => {
    const before: CadDocument = { ...createEmptyDocument(), units: 'm' };
    const l = linked();
    const json = JSON.stringify(before);
    expect(JSON.parse(json)).toBeTruthy();
    expect(linkGuard.check(l.doc, before, 'load_document')).toBeNull();
  });
});
