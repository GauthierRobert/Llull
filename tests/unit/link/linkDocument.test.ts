import { describe, it, expect } from 'vitest';
import { createEmptyDocument, type CadDocument, type InstanceEntity } from '@core/model/types';
import { LINK_TILE_THRESHOLD } from '@core/model/documentLink';
import { execute } from '@core/commands/registry';
import { serializeDocument, deserializeDocument } from '@core/commands/persistence/serialization';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';
import { LINK_MAX_TRIANGLES } from '@core/commands/link/snapshot';
import { assetSourceText, fakeTilePort, linkContext, sourceDocument, sourceText } from '../../helpers/linkSource';

const host = (): CadDocument => ({ ...createEmptyDocument(), units: 'm' });

function link(doc: CadDocument, text: string, extra: Record<string, unknown> = {}): ReturnType<typeof execute> {
  return execute(doc, 'link_document', { name: 'Plant', text, ...extra });
}

describe('link_document', () => {
  it('snapshots the 3D entities into a linked component and places one instance', () => {
    const result = link(host(), sourceText(sourceDocument(2)), { position: [5, 0, 0] });
    const data = result.data as {
      linkId: string;
      componentId: string;
      instanceId: string;
      entities: number;
      triangles: number;
      tiled: boolean;
    };
    expect(result.rejected).toBeUndefined();
    expect(result.affected).toEqual([data.instanceId]);
    expect(data).toMatchObject({ entities: 2, triangles: 24, tiled: false });
    const doc = result.document;
    expect(doc.linkOrder).toEqual([data.linkId]);
    const component = doc.components[data.componentId]!;
    expect(component.linkId).toBe(data.linkId);
    expect(component.order).toHaveLength(2);
    expect(Object.values(component.entities).every((entity) => entity.kind === 'box')).toBe(true);
    const instance = doc.entities[data.instanceId] as InstanceEntity;
    expect(instance).toMatchObject({ kind: 'instance', componentId: data.componentId, position: [5, 0, 0], name: 'Plant' });
    expect(doc.order).toEqual([data.instanceId]);
    expect(doc.links![data.linkId]).toMatchObject({
      componentId: data.componentId,
      instanceId: data.instanceId,
      overrides: { visible: true },
    });
    expect(doc.links![data.linkId]!.source).toMatchObject({ units: 'm', entities: 2, triangles: 24, path: '' });
    expect(result.summary).toContain('2 entities');
  });

  it('converts source units onto the instance scale', () => {
    const result = link(host(), sourceText(sourceDocument(1, 'mm')), { scale: [2, 2, 2], path: 'plant.llull' });
    const data = result.data as { instanceId: string; linkId: string };
    expect((result.document.entities[data.instanceId] as InstanceEntity).scale).toEqual([0.002, 0.002, 0.002]);
    expect(result.document.links![data.linkId]!.source).toMatchObject({ units: 'mm', path: 'plant.llull' });
    expect(result.summary).toContain('mm -> m');
  });

  it('reads the file from the mesh asset store by fileKey', () => {
    const ctx = linkContext();
    const key = ctx.assets.putFile(new TextEncoder().encode(sourceText(sourceDocument(1))));
    const result = execute(
      host(),
      'link_document',
      { name: 'F', fileKey: key, visible: false, appearance: 'painted', color: '#336699' },
      ctx,
    );
    const data = result.data as { linkId: string };
    expect(result.rejected).toBeUndefined();
    const stored = result.document.links![data.linkId]!;
    expect(stored.source.key).toBe(key);
    expect(stored.overrides).toMatchObject({ visible: false, appearance: { libraryId: 'painted', baseColor: { value: '#336699' } } });
  });

  it('flattens a source that itself holds links and a component', () => {
    const base = sourceDocument(2);
    const boxId = base.order.find((id) => base.entities[id]!.kind === 'box')!;
    const withComponent = execute(base, 'create_component', { name: 'Group', entityIds: [boxId] }).document;
    const middle = link(withComponent, sourceText(sourceDocument(1))).document;
    const result = link(host(), sourceText(middle));
    const data = result.data as { linkId: string; componentId: string };
    const ids = Object.keys(result.document.components);
    expect(ids).toHaveLength(3);
    expect(ids.filter((id) => id.startsWith(`${data.componentId}.`))).toHaveLength(2);
    expect(Object.values(result.document.components).every((component) => component.linkId === data.linkId)).toBe(true);
    expect(Object.keys(result.document.links!)).toEqual([data.linkId]);
  });

  it('is pure', () => {
    const doc = host();
    const text = sourceText(sourceDocument(1));
    expectPure(doc, () => link(doc, text));
  });

  it('refuses a bad source with a named code and leaves the document alone', () => {
    const doc = host();
    const text = sourceText(sourceDocument(1));
    const refused = (params: Record<string, unknown>, ctx = linkContext()): ReturnType<typeof execute> =>
      execute(doc, 'link_document', { name: 'X', ...params }, ctx);
    for (const [params, code] of [
      [{}, 'LINK_PARAM_INVALID'],
      [{ text, fileKey: 'a'.repeat(64) }, 'LINK_PARAM_INVALID'],
      [{ fileKey: 'zz' }, 'LINK_PARAM_INVALID'],
      [{ text, color: '#ffffff' }, 'LINK_PARAM_INVALID'],
      [{ text, appearance: 'unobtainium' }, 'LINK_PARAM_INVALID'],
      [{ text, appearance: 'painted', color: 'red' }, 'LINK_PARAM_INVALID'],
      [{ text: 'not json' }, 'LINK_SOURCE_INVALID'],
      [{ text: sourceText(createEmptyDocument()) }, 'LINK_SOURCE_INVALID'],
      [{ fileKey: 'b'.repeat(64) }, 'LINK_SOURCE_UNAVAILABLE'],
    ] as const) {
      const result = refused(params);
      expect(result.error?.code, JSON.stringify(params)).toBe(code);
      expectNoOp(result, doc);
    }
    const noStore = execute(doc, 'link_document', { name: 'X', fileKey: 'b'.repeat(64) }, { ...linkContext(), meshAssets: null });
    expect(noStore.error?.code).toBe('LINK_SOURCE_UNAVAILABLE');
  });

  it('refuses a source without 3D content', () => {
    const only2d = execute(host(), 'draw_polyline', {
      points: [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
    }).document;
    expect(link(host(), sourceText(only2d)).error?.code).toBe('LINK_SOURCE_INVALID');
  });
});

describe('link_document tiling', () => {
  const big = (ctx: ReturnType<typeof linkContext>, unreadable = 0): { text: string } => ({
    text: assetSourceText(ctx.assets, LINK_TILE_THRESHOLD + 1, unreadable),
  });

  it('builds tiles through ctx.meshTiles above the threshold', () => {
    const port = fakeTilePort();
    const ctx = linkContext({ meshTiles: port });
    const result = execute(host(), 'link_document', { name: 'Big', ...big(ctx) }, ctx);
    const data = result.data as { linkId: string; tiled: boolean; triangles: number };
    expect(data).toMatchObject({ tiled: true, triangles: LINK_TILE_THRESHOLD + 1 });
    expect(result.document.links![data.linkId]!.source.triangles).toBe(LINK_TILE_THRESHOLD + 1);
    expect(result.document.links![data.linkId]!.tiles).toMatchObject({ tiles: 3, levels: 2 });
    expect(port.calls).toHaveLength(1);
    expect(port.calls[0]!.input.colors[0]).toBe(0x336699);
    expect(port.calls[0]!.input.indices.length).toBe((LINK_TILE_THRESHOLD + 1) * 3);
    expect(result.summary).toContain('tiled into 3 tiles');
  });

  /** The source entity name of every triangle, read back through the member channel and the link's main component order. */
  const namesByTriangle = (members: Uint32Array, doc: CadDocument, linkId: string): string[] => {
    const main = doc.components[doc.links![linkId]!.componentId]!;
    const nameOf = (member: number): string => {
      const entity = main.entities[main.order[member]!]!;
      return entity.kind === 'mesh' && entity.asset?.triangles === LINK_TILE_THRESHOLD + 1 ? 'big' : 'lost';
    };
    return Array.from(members, nameOf);
  };

  it('feeds the member channel: each entity triangle range carries its position in the main component order', () => {
    const port = fakeTilePort();
    const ctx = linkContext({ meshTiles: port });
    const result = execute(host(), 'link_document', { name: 'Big', ...big(ctx, 2) }, ctx);
    const { linkId } = result.data as { linkId: string };
    const members = port.calls[0]!.input.members!;
    expect(members).toHaveLength(LINK_TILE_THRESHOLD + 3);
    const names = namesByTriangle(members, result.document, linkId);
    expect([names[0], names[LINK_TILE_THRESHOLD], names[LINK_TILE_THRESHOLD + 1], names[LINK_TILE_THRESHOLD + 2]]).toEqual([
      'big',
      'big',
      'lost',
      'lost',
    ]);
    expect(members[LINK_TILE_THRESHOLD]).toBe(members[0]);
    expect(members[LINK_TILE_THRESHOLD + 1]).not.toBe(members[LINK_TILE_THRESHOLD + 2]);
    expect(new Set(members).size).toBe(3);
  });

  it('refresh_link renumbers the members when the source order changes', () => {
    const port = fakeTilePort();
    const ctx = linkContext({ meshTiles: port });
    const text = assetSourceText(ctx.assets, LINK_TILE_THRESHOLD + 1, 2);
    const first = execute(host(), 'link_document', { name: 'Big', text }, ctx);
    const { linkId } = first.data as { linkId: string };
    const swapped = deserializeDocument(text);
    const reordered = serializeDocument({ ...swapped, order: [...swapped.order].reverse() });
    const refreshed = execute(first.document, 'refresh_link', { linkId, text: reordered }, ctx);
    expect(refreshed.rejected).toBeUndefined();
    expect(port.calls).toHaveLength(2);
    const before = port.calls[0]!.input.members!;
    const after = port.calls[1]!.input.members!;
    expect(Array.from(after)).not.toEqual(Array.from(before));
    const names = namesByTriangle(after, refreshed.document, linkId);
    expect([names[0], names[names.length - 1]]).toEqual(['lost', 'big']);
  });

  it('links untiled with LINK_UNTILED when no port is installed', () => {
    const ctx = linkContext({ meshTiles: null });
    const result = execute(host(), 'link_document', { name: 'Big', ...big(ctx) }, ctx);
    const data = result.data as { linkId: string; tiled: boolean; warnings: Array<{ code: string }> };
    expect(result.rejected).toBeUndefined();
    expect(data.tiled).toBe(false);
    expect(data.warnings.map((warning) => warning.code)).toEqual(['LINK_UNTILED']);
    expect(result.document.links![data.linkId]!.tiles).toBeUndefined();
    expect(result.summary).toContain('LINK_UNTILED');
  });

  it('links untiled with the port code (plus an LOD note for an unreadable asset) when the port fails', () => {
    const port = fakeTilePort({ ok: false, code: 'MESH_TILE_FAILED', message: 'boom' });
    const ctx = linkContext({ meshTiles: port });
    const result = execute(host(), 'link_document', { name: 'Big', ...big(ctx, 1) }, ctx);
    const data = result.data as { warnings: Array<{ code: string }>; tiled: boolean };
    expect(data.tiled).toBe(false);
    expect(data.warnings.map((warning) => warning.code)).toEqual(['LINK_ASSET_LOD_ONLY', 'MESH_TILE_FAILED']);
  });

  it('counts the triangles the asset store holds, never the count the document claims', () => {
    const port = fakeTilePort();
    const ctx = linkContext({ meshTiles: port });
    const text = assetSourceText(ctx.assets, 2, 1, 4_000_000_000);
    const result = execute(host(), 'link_document', { name: 'Lying', text }, ctx);
    const data = result.data as { linkId: string; triangles: number; tiled: boolean };
    expect(result.rejected).toBeUndefined();
    expect(data).toMatchObject({ triangles: 3, tiled: false });
    expect(result.document.links![data.linkId]!.source.triangles).toBe(3);
    expect(port.calls).toHaveLength(0);
  });

  it('refuses a snapshot over the triangle limit with LINK_LIMIT before allocating anything', () => {
    const port = fakeTilePort();
    const ctx = linkContext({ meshTiles: port });
    const key = 'e'.repeat(64);
    const text = assetSourceText(ctx.assets, 1, 1, 1);
    ctx.assets.manifest = (asset) =>
      asset === 'd'.repeat(64) ? { key, triangles: LINK_MAX_TRIANGLES + 1, vertices: 3, bounds: { min: [0, 0, 0], max: [1, 1, 1] } } : null;
    const doc = host();
    const result = execute(doc, 'link_document', { name: 'Huge', text }, ctx);
    expect(result.error?.code).toBe('LINK_LIMIT');
    expect(result.summary).toContain(String(LINK_MAX_TRIANGLES));
    expectNoOp(result, doc);
    const linked = execute(doc, 'link_document', { name: 'Seed', text: sourceText(sourceDocument(1)) });
    const refreshed = execute(linked.document, 'refresh_link', { linkId: linked.document.linkOrder![0]!, text }, ctx);
    expect(refreshed.error?.code).toBe('LINK_LIMIT');
    expectNoOp(refreshed, linked.document);
    expect(port.calls).toHaveLength(0);
  });

  it('never calls the port for a small link', () => {
    const port = fakeTilePort();
    execute(host(), 'link_document', { name: 'Small', text: sourceText(sourceDocument(1)) }, linkContext({ meshTiles: port }));
    expect(port.calls).toHaveLength(0);
  });
});

describe('links persist and replay', () => {
  it('round-trips through serialize / deserialize', () => {
    const doc = link(host(), sourceText(sourceDocument(2))).document;
    expect(deserializeDocument(serializeDocument(doc))).toEqual(doc);
  });

  it('refuses a corrupt link slice on load', () => {
    const doc = link(host(), sourceText(sourceDocument(1))).document;
    const id = doc.linkOrder![0]!;
    const broken = (patch: (links: Record<string, Record<string, unknown>>) => void): string => {
      const copy = JSON.parse(serializeDocument(doc)) as { document: { links: Record<string, Record<string, unknown>> } };
      patch(copy.document.links);
      return JSON.stringify(copy);
    };
    for (const patch of [
      (links: Record<string, Record<string, unknown>>) => (links[id]!['componentId'] = 'nope'),
      (links: Record<string, Record<string, unknown>>) => (links[id]!['instanceId'] = 'nope'),
      (links: Record<string, Record<string, unknown>>) =>
        (links[id]!['source'] = { path: '', key: 'x', units: 'm', entities: 1, triangles: 1 }),
      (links: Record<string, Record<string, unknown>>) => (links[id]!['overrides'] = { visible: 'yes' }),
      (links: Record<string, Record<string, unknown>>) => (links[id]!['tiles'] = { key: 'q' }),
      (links: Record<string, Record<string, unknown>>) => (links[id]!['name'] = 7),
    ])
      expect(() => deserializeDocument(broken(patch))).toThrow(/links/);
    const orphan = JSON.parse(serializeDocument(doc)) as { document: { links: unknown; linkOrder: string[] } };
    delete (orphan.document as { links?: unknown }).links;
    delete (orphan.document as { linkOrder?: unknown }).linkOrder;
    expect(() => deserializeDocument(JSON.stringify(orphan))).toThrow(/linkId/);
    const order = JSON.parse(serializeDocument(doc)) as { document: { linkOrder: string[] } };
    order.document.linkOrder = [];
    expect(() => deserializeDocument(JSON.stringify(order))).toThrow(/linkOrder/);
  });

  it('mints identical step-scoped ids on replay and survives replay_history', () => {
    const text = sourceText(sourceDocument(1));
    const first = link(host(), text);
    const second = link(host(), text);
    expect(first.document.linkOrder).toEqual(second.document.linkOrder);
    expect(first.document.linkOrder![0]).toMatch(/^link-1\.\d+$/);
    const replayed = execute(first.document, 'replay_history', {});
    expect(replayed.rejected).toBeUndefined();
    expect(replayed.document.links).toEqual(first.document.links);
    expect(replayed.document.components).toEqual(first.document.components);
    expect(Object.keys(replayed.document.entities)).toEqual(Object.keys(first.document.entities));
  });

  it('drops the linked components when replay runs without the link step', () => {
    const linked = link(host(), sourceText(sourceDocument(1))).document;
    const suppressed = execute(linked, 'set_step_suppressed', { stepId: linked.featureHistory[0]!.id, suppressed: true });
    expect(suppressed.document.links).toBeUndefined();
    expect(Object.keys(suppressed.document.components)).toHaveLength(0);
  });
});
