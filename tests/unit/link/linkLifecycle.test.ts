import { describe, it, expect } from 'vitest';
import { createEmptyDocument, type CadDocument, type InstanceEntity } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { expectNoOp } from '../../helpers/expectNoOp';
import { sourceDocument, sourceText } from '../../helpers/linkSource';

const host = (): CadDocument => ({ ...createEmptyDocument(), units: 'm' });

describe('link lifecycle: link, move, refused delete, refresh, override, embed, undo, clear, replay', () => {
  const linkedResult = execute(host(), 'link_document', { name: 'Plant', text: sourceText(sourceDocument(2)) });
  const { linkId, componentId, instanceId } = linkedResult.data as { linkId: string; componentId: string; instanceId: string };

  it('keeps the link through move, refused delete, override and refresh', () => {
    const moved = execute(linkedResult.document, 'move_entities', { ids: [instanceId], delta: [3, 0, 0] });
    expect(moved.rejected).toBeUndefined();
    expect((moved.document.entities[instanceId] as InstanceEntity).position[0]).toBe(3);
    const refused = execute(moved.document, 'delete_entities', { ids: [instanceId] });
    expect(refused.error?.code).toBe('LINK_READ_ONLY');
    expectNoOp(refused, moved.document);
    const painted = execute(moved.document, 'set_link_override', { linkId, appearance: 'painted' });
    const refreshed = execute(painted.document, 'refresh_link', { linkId, text: sourceText(sourceDocument(3)) });
    expect(refreshed.rejected).toBeUndefined();
    expect(refreshed.document.links![linkId]!.overrides.appearance).toBeDefined();
    expect((refreshed.document.entities[instanceId] as InstanceEntity).position[0]).toBe(3);
    expect(refreshed.document.components[componentId]!.order).toHaveLength(3);
  });

  it('embeds into editable components and undo (the previous document) restores the link', () => {
    const embedded = execute(linkedResult.document, 'embed_link', { linkId });
    expect(embedded.document.links).toBeUndefined();
    expect(Object.values(embedded.document.components).every((component) => component.linkId === undefined)).toBe(true);
    const memberId = embedded.document.components[componentId]!.order[0]!;
    expect(
      execute(embedded.document, 'create_component', { name: 'Own', entityIds: [memberId], componentId: 'own' }).rejected,
    ).toBeUndefined();
    const restored = deserializeDocument(serializeDocument(linkedResult.document));
    expect(restored).toEqual(linkedResult.document);
    expect(execute(restored, 'delete_entities', { ids: [instanceId] }).error?.code).toBe('LINK_READ_ONLY');
  });

  it('clear_document drops every link and replay_history re-derives the same link', () => {
    const cleared = execute(linkedResult.document, 'clear_document', {});
    expect(cleared.rejected).toBeUndefined();
    expect(cleared.document.links).toBeUndefined();
    expect(Object.keys(cleared.document.components)).toEqual([]);
    const replayed = execute(linkedResult.document, 'replay_history', {});
    expect(replayed.rejected).toBeUndefined();
    expect(replayed.document.links).toEqual(linkedResult.document.links);
    expect(replayed.document.components).toEqual(linkedResult.document.components);
  });
});
