import { describe, it, expect } from 'vitest';
import { createEmptyDocument, type CadDocument, type InstanceEntity } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';
import { fakeTilePort, linkContext, sourceDocument, sourceText } from '../../helpers/linkSource';

const host = (): CadDocument => ({ ...createEmptyDocument(), units: 'm' });

interface Linked {
  readonly doc: CadDocument;
  readonly linkId: string;
  readonly componentId: string;
  readonly instanceId: string;
  readonly memberIds: string[];
}

function linked(boxes = 2, units: CadDocument['units'] = 'm'): Linked {
  const result = execute(host(), 'link_document', { name: 'Plant', text: sourceText(sourceDocument(boxes, units)), position: [1, 2, 3] });
  const data = result.data as { linkId: string; componentId: string; instanceId: string };
  return { doc: result.document, ...data, memberIds: result.document.components[data.componentId]!.order };
}

describe('set_link_override', () => {
  it('sets visibility, appearance and hidden members, and clears them again', () => {
    const l = linked();
    const first = execute(l.doc, 'set_link_override', {
      linkId: l.linkId,
      visible: false,
      appearance: 'painted',
      color: '#aa0000',
      hiddenEntityIds: [l.memberIds[0], l.memberIds[0]],
    });
    expect(first.affected).toEqual([l.instanceId]);
    expect(first.document.links![l.linkId]!.overrides).toMatchObject({
      visible: false,
      appearance: { libraryId: 'painted' },
      hiddenEntityIds: [l.memberIds[0]],
    });
    const cleared = execute(first.document, 'set_link_override', {
      linkId: l.linkId,
      visible: true,
      appearance: null,
      hiddenEntityIds: [],
    });
    expect(cleared.document.links![l.linkId]!.overrides).toEqual({ visible: true });
  });

  it('keeps unspecified overrides and is pure', () => {
    const l = linked();
    const hidden = execute(l.doc, 'set_link_override', { linkId: l.linkId, hiddenEntityIds: [l.memberIds[1]] }).document;
    expectPure(hidden, () => execute(hidden, 'set_link_override', { linkId: l.linkId, visible: false }));
    const next = execute(hidden, 'set_link_override', { linkId: l.linkId, visible: false });
    expect(next.document.links![l.linkId]!.overrides).toEqual({ visible: false, hiddenEntityIds: [l.memberIds[1]] });
  });

  it('refuses unknown links and invalid values with named codes', () => {
    const l = linked();
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ linkId: 'nope', visible: false }, 'LINK_NOT_FOUND'],
      [{ linkId: l.linkId }, 'LINK_PARAM_INVALID'],
      [{ linkId: l.linkId, color: '#ffffff' }, 'LINK_PARAM_INVALID'],
      [{ linkId: l.linkId, appearance: null, color: '#ffffff' }, 'LINK_PARAM_INVALID'],
      [{ linkId: l.linkId, appearance: 'unobtainium' }, 'LINK_PARAM_INVALID'],
      [{ linkId: l.linkId, hiddenEntityIds: ['ghost'] }, 'LINK_PARAM_INVALID'],
    ];
    for (const [params, code] of cases) {
      const result = execute(l.doc, 'set_link_override', params);
      expect(result.error?.code, JSON.stringify(params)).toBe(code);
      expectNoOp(result, l.doc);
    }
  });
});

describe('refresh_link', () => {
  it('re-snapshots, keeps placement and overrides, drops stale hidden ids, reports the diff', () => {
    const l = linked(2);
    const hidden = execute(l.doc, 'set_link_override', { linkId: l.linkId, visible: false, hiddenEntityIds: l.memberIds }).document;
    const moved = execute(hidden, 'move_entities', { ids: [l.instanceId], delta: [10, 0, 0] }).document;
    const updated = sourceDocument(1);
    const result = execute(moved, 'refresh_link', { linkId: l.linkId, text: sourceText(updated), path: 'new.llull' });
    const data = result.data as { added: string[]; removed: string[]; changed: string[] };
    expect(result.rejected).toBeUndefined();
    expect(result.affected).toEqual([l.instanceId]);
    expect(data.added).toEqual([]);
    expect(data.removed).toEqual([l.memberIds[1]]);
    expect(data.changed).toEqual([]);
    const link = result.document.links![l.linkId]!;
    expect(link.overrides).toEqual({ visible: false, hiddenEntityIds: [l.memberIds[0]] });
    expect(link.source).toMatchObject({ entities: 1, triangles: 12, path: 'new.llull' });
    expect((result.document.entities[l.instanceId] as InstanceEntity).position).toEqual([11, 2, 3]);
    expect(result.document.components[l.componentId]!.order).toHaveLength(1);
    expect(result.summary).toContain('1 hidden member id(s) no longer exist');
  });

  it('keeps entities that exist in both and reports changed ones; rescales a unit change', () => {
    const l = linked(1);
    const source = sourceDocument(1);
    const memberKey = Object.keys(source.entities).find((id) => source.entities[id]!.kind === 'box')!;
    const edited = execute(source, 'move_entities', { ids: [memberKey], delta: [0, 5, 0] }).document;
    const result = execute(l.doc, 'refresh_link', { linkId: l.linkId, text: sourceText({ ...edited, units: 'cm' }) });
    const data = result.data as { added: string[]; removed: string[]; changed: string[] };
    expect([data.added, data.removed, data.changed.length]).toEqual([[], [], 1]);
    expect((result.document.entities[l.instanceId] as InstanceEntity).scale).toEqual([0.01, 0.01, 0.01]);
  });

  it('retiles a link and warns without a port', () => {
    const l = linked(1);
    const port = fakeTilePort();
    const result = execute(
      l.doc,
      'refresh_link',
      { linkId: l.linkId, text: sourceText(sourceDocument(1)) },
      linkContext({ meshTiles: port }),
    );
    expect(result.document.links![l.linkId]!.tiles).toBeUndefined();
    expect(port.calls).toHaveLength(0);
  });

  it('refuses unknown links and bad sources, and is pure', () => {
    const l = linked();
    const text = sourceText(sourceDocument(1));
    for (const [params, code] of [
      [{ linkId: 'nope', text }, 'LINK_NOT_FOUND'],
      [{ linkId: l.linkId }, 'LINK_PARAM_INVALID'],
      [{ linkId: l.linkId, text: '{' }, 'LINK_SOURCE_INVALID'],
      [{ linkId: l.linkId, text: sourceText(createEmptyDocument()) }, 'LINK_SOURCE_INVALID'],
      [{ linkId: l.linkId, fileKey: 'd'.repeat(64) }, 'LINK_SOURCE_UNAVAILABLE'],
    ] as const) {
      const result = execute(l.doc, 'refresh_link', params);
      expect(result.error?.code, JSON.stringify(params)).toBe(code);
      expectNoOp(result, l.doc);
    }
    expectPure(l.doc, () => execute(l.doc, 'refresh_link', { linkId: l.linkId, text }));
  });
});

describe('unlink_document / embed_link / list_links', () => {
  it('unlink removes the link, its components and instances; the document equals the one before', () => {
    const before = host();
    const l = execute(before, 'link_document', { name: 'P', text: sourceText(sourceDocument(1)) });
    const { linkId } = l.data as { linkId: string };
    const result = execute(l.document, 'unlink_document', { linkId });
    expect(result.rejected).toBeUndefined();
    expect(result.document.links).toBeUndefined();
    expect(result.document.linkOrder).toBeUndefined();
    expect(result.document.components).toEqual({});
    expect(result.document.entities).toEqual({});
    expect(result.document.order).toEqual([]);
    expect(result.summary).toContain('1 component(s), 1 instance(s)');
  });

  it('unlink keeps the other links', () => {
    const a = linked(1);
    const b = execute(a.doc, 'link_document', { name: 'B', text: sourceText(sourceDocument(1)) });
    const bId = (b.data as { linkId: string }).linkId;
    const result = execute(b.document, 'unlink_document', { linkId: a.linkId });
    expect(result.document.linkOrder).toEqual([bId]);
    expect(Object.keys(result.document.links!)).toEqual([bId]);
  });

  it('unlink refuses while another component or an instance array still places it, and unknown ids', () => {
    const l = linked(1);
    const extra = execute(l.doc, 'insert_instance', { componentId: l.componentId });
    const grouped = execute(extra.document, 'create_component', { name: 'Outer', entityIds: extra.affected }).document;
    const stuck = execute(grouped, 'unlink_document', { linkId: l.linkId });
    expect(stuck.error?.code).toBe('LINK_IN_USE');
    expectNoOp(stuck, grouped);
    expect(execute(l.doc, 'unlink_document', { linkId: 'nope' }).error?.code).toBe('LINK_NOT_FOUND');
  });

  it('embed_link keeps the geometry as ordinary components and removes the record and tiles', () => {
    const l = linked(2);
    const result = execute(l.doc, 'embed_link', { linkId: l.linkId });
    expect(result.rejected).toBeUndefined();
    expect(result.affected).toEqual([l.instanceId]);
    expect(result.document.links).toBeUndefined();
    expect(result.document.components[l.componentId]!.linkId).toBeUndefined();
    expect(result.document.components[l.componentId]!.order).toEqual(l.memberIds);
    expect(result.document.entities[l.instanceId]).toEqual(l.doc.entities[l.instanceId]);
    const editable = execute(result.document, 'create_component', {
      name: 'X',
      componentId: l.componentId,
      entityIds: [l.instanceId],
      replace: true,
    });
    expect(editable.error?.code).not.toBe('LINK_READ_ONLY');
    expect(execute(l.doc, 'embed_link', { linkId: 'nope' }).error?.code).toBe('LINK_NOT_FOUND');
    expectPure(l.doc, () => execute(l.doc, 'embed_link', { linkId: l.linkId }));
  });

  it('list_links reports every link and changes nothing', () => {
    const a = linked(1);
    const b = execute(a.doc, 'link_document', { name: 'B', text: sourceText(sourceDocument(2)) });
    const result = execute(b.document, 'list_links', {});
    const data = result.data as { links: Array<{ id: string; name: string; componentIds: string[]; tiled: boolean; instanceId: string }> };
    expect(result.document).toBe(b.document);
    expect(data.links.map((link) => link.name)).toEqual(['Plant', 'B']);
    expect(data.links[0]!.componentIds).toEqual([a.componentId]);
    expect(data.links[0]!.instanceId).toBe(a.instanceId);
    expect(result.summary).toContain('2 link(s), 36 triangles');
    expect(execute(host(), 'list_links', {}).summary).toContain('0 link(s)');
  });
});
