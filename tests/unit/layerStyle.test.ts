/** EN11: layer / entity line style, layer filters, per-view layer overrides, DXF linetype / lineweight round trip, load validation. */
import { describe, expect, it } from 'vitest';
import { type CadDocument, DEFAULT_LAYER_ID, createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { LINETYPE_PATTERNS, globMatches, layerMatchesFilter, resolveLineStyle } from '@core/model/layerStyle';
import { parseDxf } from '@lib/dxfRead';
import { expectNoOp, expectPure } from '../helpers/expectNoOp';
import { run } from '../helpers/runFixtures';

const D = DEFAULT_LAYER_ID;

function withLine(): { doc: CadDocument; line: string; layer: string } {
  let doc = run(createEmptyDocument(), 'add_layer', { name: 'Walls', color: '#112233' });
  const layer = doc.layerOrder[1] as string;
  const drawn = execute(doc, 'draw_polyline', {
    points: [
      [0, 0],
      [10, 0],
    ],
  });
  doc = run(drawn.document, 'set_entity_layer', { entityId: drawn.affected[0], layerId: layer });
  return { doc, line: drawn.affected[0] as string, layer };
}

describe('update_layer: line style', () => {
  it('sets linetype, lineweight, scale and plot; "default" clears the weight', () => {
    const { doc, layer } = withLine();
    const r = execute(doc, 'update_layer', { id: layer, linetype: 'dashed', lineweight: 0.5, linetypeScale: 2, plot: false });
    expect(r.affected).toEqual([layer]);
    expect(r.document.layers[layer]).toMatchObject({ linetype: 'dashed', lineweight: 0.5, linetypeScale: 2, plot: false });
    expectPure(doc, () => execute(doc, 'update_layer', { id: layer, lineweight: 1 }));
    const cleared = execute(r.document, 'update_layer', { id: layer, lineweight: 'default' });
    expect(cleared.affected).toEqual([layer]);
    expect('lineweight' in (cleared.document.layers[layer] as object)).toBe(false);
    expect(cleared.document.layers[layer]).toMatchObject({ linetype: 'dashed' });
    expect(cleared.summary).toContain('lineweight = "default"');
  });

  it.each<[object, string]>([
    [{ lineweight: 0.4 }, 'lineweight must be one of'],
    [{ linetypeScale: 0 }, 'linetypeScale must be'],
    [{ linetypeScale: 5000 }, 'linetypeScale must be'],
    [{ linetype: 'wavy' }, 'invalid params'],
  ])('%j is a no-op', (patch, text) => {
    const { doc, layer } = withLine();
    expectNoOp(execute(doc, 'update_layer', { id: layer, ...patch }), doc, text);
  });
});

describe('set_entity_style', () => {
  it('overrides linetype / lineweight and bylayer drops them; resolution is entity > layer > default', () => {
    const { doc, line, layer } = withLine();
    const styled = execute(doc, 'set_entity_style', { entityIds: [line, 'ghost'], linetype: 'center', lineweight: 0.7 });
    expect(styled.affected).toEqual([line]);
    expect(styled.document.entities[line]).toMatchObject({ linetype: 'center', lineweight: 0.7 });
    expect(styled.summary).toContain('ghost');
    expectPure(doc, () => execute(doc, 'set_entity_style', { entityIds: [line], linetype: 'dot' }));
    const onlyType = run(styled.document, 'set_entity_style', { entityIds: [line], lineweight: 'bylayer' });
    expect(onlyType.entities[line]).toMatchObject({ linetype: 'center' });
    expect('lineweight' in (onlyType.entities[line] as object)).toBe(false);
    const free = run(onlyType, 'set_entity_style', { entityIds: [line], linetype: 'bylayer' });
    expect('linetype' in (free.entities[line] as object)).toBe(false);
    const layered = run(free, 'update_layer', { id: layer, linetype: 'dashed', lineweight: 1, linetypeScale: 2 });
    const resolved = resolveLineStyle(layered.entities[line] as never, layered.layers[layer]);
    expect(resolved).toMatchObject({ linetype: 'dashed', lineweightMm: 1, pattern: [1, 0.5] });
    expect(resolveLineStyle({ linetype: 'dot' }, undefined)).toMatchObject({ linetype: 'dot', lineweightMm: null, pattern: [0, 0.25] });
    expect(resolveLineStyle({}, undefined).pattern).toEqual(LINETYPE_PATTERNS.continuous);
  });

  it.each<[object, string]>([
    [{ entityIds: ['ghost'], linetype: 'dashed' }, 'ghost'],
    [{ entityIds: ['x'] }, 'give linetype'],
    [{ entityIds: ['x'], lineweight: 0.4 }, 'lineweight must be one of'],
  ])('%j is a no-op', (params, text) => {
    const { doc, line } = withLine();
    const patched = JSON.parse(JSON.stringify(params).replace('"x"', JSON.stringify(line))) as object;
    expectNoOp(execute(doc, 'set_entity_style', patched), doc, text);
  });

  it('a locked layer refuses the edit', () => {
    const { doc, line, layer } = withLine();
    const locked = run(doc, 'update_layer', { id: layer, locked: true });
    expect(execute(locked, 'set_entity_style', { entityIds: [line], linetype: 'dashed' }).affected).toEqual([]);
  });
});

describe('layer filters', () => {
  it('globs match case-insensitively without regex', () => {
    expect(globMatches('A-*', 'a-wall')).toBe(true);
    expect(globMatches('?-wall', 'A-wall')).toBe(true);
    expect(globMatches('*wall*', 'xx WALLS')).toBe(true);
    expect(globMatches('A-*', 'B-wall')).toBe(false);
    expect(globMatches('a*b*c', 'aXbYb')).toBe(false);
    expect(globMatches('*'.repeat(50) + 'x', 'a'.repeat(200))).toBe(false);
  });

  it('property and group filters list their layers; delete_layer prunes group members; delete_layer_filter removes', () => {
    const { doc, layer } = withLine();
    const property = execute(doc, 'create_layer_filter', { name: 'Walls only', kind: 'property', namePattern: 'wal*', locked: false });
    expect(property.data).toMatchObject({ layerIds: [layer] });
    const filterId = (property.data as { filterId: string }).filterId;
    const group = execute(property.document, 'create_layer_filter', { name: 'Pair', kind: 'group', layerIds: [layer, D] });
    expect(group.data).toMatchObject({ layerIds: [D, layer] });
    expectPure(doc, () => execute(doc, 'create_layer_filter', { name: 'x', kind: 'property', visible: true }));
    const groupId = (group.data as { filterId: string }).filterId;
    const deleted = run(group.document, 'delete_layer', { id: layer });
    expect(deleted.layerFilters?.[groupId]).toMatchObject({ layerIds: [D] });
    expect(layerMatchesFilter(doc.layers[D] as never, deleted.layerFilters?.[filterId] as never)).toBe(false);
    const gone = execute(deleted, 'delete_layer_filter', { id: filterId });
    expect(Object.keys(gone.document.layerFilters ?? {})).toEqual([groupId]);
    const none = run(gone.document, 'delete_layer_filter', { id: groupId });
    expect('layerFilters' in none).toBe(false);
    expect(
      layerMatchesFilter(
        { id: 'a', name: 'A', visible: true, locked: false, color: '#ABCDEF' },
        { id: 'f', name: 'f', kind: 'property', color: '#abcdef' },
      ),
    ).toBe(true);
  });

  it.each<[object, string]>([
    [{ name: ' ', kind: 'property', locked: true }, 'name must not be empty'],
    [{ name: 'a', kind: 'property' }, 'needs namePattern'],
    [{ name: 'a', kind: 'property', color: 'red' }, 'color must be'],
    [{ name: 'a', kind: 'property', namePattern: '' }, 'namePattern must be'],
    [{ name: 'a', kind: 'property', locked: true, layerIds: [D] }, 'belongs to a group'],
    [{ name: 'a', kind: 'group', layerIds: [] }, 'group filter takes'],
    [{ name: 'a', kind: 'group', layerIds: [D], locked: true }, 'group filter takes'],
    [{ name: 'a', kind: 'group', layerIds: ['ghost'] }, 'unknown layer'],
  ])('%j is a no-op', (params, text) => {
    const doc = createEmptyDocument();
    expectNoOp(execute(doc, 'create_layer_filter', params), doc, text);
  });

  it('a duplicate name and an unknown delete are no-ops; clear_document keeps filters with the layers', () => {
    const doc = run(createEmptyDocument(), 'create_layer_filter', { name: 'F', kind: 'property', locked: true });
    expectNoOp(execute(doc, 'create_layer_filter', { name: 'F', kind: 'property', locked: false }), doc, 'already exists');
    expectNoOp(execute(doc, 'delete_layer_filter', { id: 'ghost' }), doc, 'ghost');
    expect(run(doc, 'clear_document', { keepLayers: true }).layerFilters).toBeDefined();
    expect(run(doc, 'clear_document', {}).layerFilters).toBeUndefined();
  });
});

describe('set_viewport_layer_override and sheets', () => {
  function sheet(): { doc: CadDocument; sheetId: string; viewId: string; layer: string; solid: string } {
    let doc = run(createEmptyDocument(), 'add_layer', { name: 'Steel' });
    const layer = doc.layerOrder[1] as string;
    const box = execute(doc, 'add_box', { size: [100, 60, 40] });
    doc = run(box.document, 'set_entity_layer', { entityId: box.affected[0], layerId: layer });
    const made = execute(doc, 'create_sheet', { name: 'P', views: ['front'], title: 'T', date: '2026-01-02' });
    return {
      doc: made.document,
      sheetId: made.affected[0] as string,
      viewId: made.affected[1] as string,
      layer,
      solid: box.affected[0] as string,
    };
  }
  const svgOf = (doc: CadDocument, sheetId: string): string => (execute(doc, 'export_sheet_svg', { sheetId }).data as { svg: string }).svg;

  it('stores colour / linetype / lineweight, merges, clears, and the sheet paints them per view', () => {
    const { doc, sheetId, viewId, layer } = sheet();
    const plain = svgOf(doc, sheetId);
    expect(plain).not.toContain('style="stroke');
    const set = execute(doc, 'set_viewport_layer_override', {
      sheetId,
      viewId,
      layerId: layer,
      color: '#ff0000',
      linetype: 'dashed',
      lineweight: 0.5,
    });
    expect(set.affected).toEqual([viewId]);
    const view = set.document.drawings?.sheets[sheetId]?.views[0];
    expect(view?.layerOverrides?.[layer]).toEqual({ color: '#ff0000', linetype: 'dashed', lineweight: 0.5 });
    expectPure(doc, () => execute(doc, 'set_viewport_layer_override', { sheetId, viewId, layerId: layer, visible: false }));
    const svg = svgOf(set.document, sheetId);
    expect(svg).toContain('style="stroke:#ff0000;stroke-width:0.5;stroke-dasharray:0.5 0.25"');
    const merged = run(set.document, 'set_viewport_layer_override', {
      sheetId,
      viewId,
      layerId: layer,
      color: 'bylayer',
      linetype: 'bylayer',
      visible: false,
    });
    expect(merged.drawings?.sheets[sheetId]?.views[0]?.layerOverrides?.[layer]).toEqual({ lineweight: 0.5, visible: false });
    expect(execute(merged, 'export_sheet_svg', { sheetId }).data).toMatchObject({ skipped: [{ id: viewId }] });
    const shown = run(merged, 'set_viewport_layer_override', { sheetId, viewId, layerId: layer, visible: true });
    expect(shown.drawings?.sheets[sheetId]?.views[0]?.layerOverrides?.[layer]).toEqual({ lineweight: 0.5 });
    const cleared = run(shown, 'set_viewport_layer_override', { sheetId, viewId, layerId: layer, clear: true });
    expect(cleared.drawings?.sheets[sheetId]?.views[0] && 'layerOverrides' in cleared.drawings.sheets[sheetId].views[0]).toBe(false);
  });

  it('layer style and plot=false reach the sheet; deleting the layer prunes the override', () => {
    const { doc, sheetId, viewId, layer } = sheet();
    const dotted = run(doc, 'update_layer', { id: layer, linetype: 'dot', lineweight: 1 });
    expect(svgOf(dotted, sheetId)).toContain('stroke-width:1;stroke-dasharray:0 0.25;stroke-linecap:round');
    const hidden = run(dotted, 'update_layer', { id: layer, plot: false });
    expect(execute(hidden, 'export_sheet_svg', { sheetId }).data).toMatchObject({ skipped: [{ id: viewId }] });
    const overridden = run(doc, 'set_viewport_layer_override', { sheetId, viewId, layerId: layer, lineweight: 0.7 });
    const pruned = run(overridden, 'delete_layer', { id: layer });
    expect(pruned.drawings?.sheets[sheetId]?.views[0] && 'layerOverrides' in pruned.drawings.sheets[sheetId].views[0]).toBe(false);
  });

  it.each<[(ctx: ReturnType<typeof sheet>) => object, string]>([
    [({ viewId, layer }) => ({ sheetId: 'ghost', viewId, layerId: layer, visible: false }), 'no sheet'],
    [({ sheetId, layer }) => ({ sheetId, viewId: 'ghost', layerId: layer, visible: false }), "no view 'ghost'"],
    [({ sheetId, viewId }) => ({ sheetId, viewId, layerId: 'ghost', visible: false }), "no layer 'ghost'"],
    [({ sheetId, viewId, layer }) => ({ sheetId, viewId, layerId: layer }), 'give visible'],
    [({ sheetId, viewId, layer }) => ({ sheetId, viewId, layerId: layer, color: 'red' }), 'color must be'],
    [({ sheetId, viewId, layer }) => ({ sheetId, viewId, layerId: layer, lineweight: 0.4 }), 'lineweight must be'],
  ])('rejects bad input %#', (params, text) => {
    const ctx = sheet();
    expectNoOp(execute(ctx.doc, 'set_viewport_layer_override', params(ctx)), ctx.doc, text);
  });
});

describe('DXF export / import of layer styles', () => {
  it('writes LTYPE entries, group 6 / 370 / 48 / 290 and reads them back', () => {
    const { doc, line, layer } = withLine();
    const styled = run(
      run(doc, 'update_layer', { id: layer, linetype: 'hidden', lineweight: 0.35, linetypeScale: 2, plot: false }),
      'set_entity_style',
      { entityIds: [line], linetype: 'center', lineweight: 1.4 },
    );
    const dxf = (execute(styled, 'export_dxf', {}).data as { dxf: string }).dxf;
    const parsed = parseDxf(dxf);
    expect(parsed?.layerStyles.get('Walls')).toMatchObject({ linetype: 'HIDDEN', lineweight: 35, plot: false });
    expect(dxf).toContain('LTYPE');
    expect(dxf.split('\n')).toEqual(expect.arrayContaining(['CENTER', 'HIDDEN']));
    const back = execute(createEmptyDocument(), 'import_dxf', { text: dxf }).document;
    const walls = Object.values(back.layers).find((l) => l.name === 'Walls');
    expect(walls).toMatchObject({ linetype: 'hidden', lineweight: 0.35, linetypeScale: 2, plot: false });
    const imported = Object.values(back.entities)[0];
    expect(imported).toMatchObject({ kind: 'line', linetype: 'center', lineweight: 1.4 });
  });

  it('an entity that repeats its layer style is ByLayer, foreign linetype names map by family, defaults write nothing', () => {
    const { doc, line, layer } = withLine();
    const same = run(run(doc, 'update_layer', { id: layer, linetype: 'dashed', lineweight: 0.5 }), 'set_entity_style', {
      entityIds: [line],
      linetype: 'dashed',
      lineweight: 0.5,
    });
    const back = execute(createEmptyDocument(), 'import_dxf', {
      text: (execute(same, 'export_dxf', {}).data as { dxf: string }).dxf,
    }).document;
    const entity = Object.values(back.entities)[0] as unknown as Record<string, unknown>;
    expect(entity['linetype']).toBeUndefined();
    expect(entity['lineweight']).toBeUndefined();
    const plain = (execute(doc, 'export_dxf', {}).data as { dxf: string }).dxf;
    expect(plain).not.toContain('DASHED');
    const foreign = plain.replace('\n8\nWalls\n', '\n8\nWalls\n6\nDASHED2\n370\n53\n');
    const imported = Object.values(execute(createEmptyDocument(), 'import_dxf', { text: foreign }).document.entities)[0];
    expect(imported).toMatchObject({ linetype: 'dashed', lineweight: 0.5 });
  });
});

describe('load validation', () => {
  function raw(edit: (document: Record<string, unknown>) => void): string {
    const { doc } = withLine();
    const envelope = JSON.parse(serializeDocument(run(doc, 'create_layer_filter', { name: 'F', kind: 'group', layerIds: [D] }))) as {
      document: Record<string, unknown>;
    };
    edit(envelope.document);
    return JSON.stringify(envelope);
  }
  const layers = (d: Record<string, unknown>): Record<string, Record<string, unknown>> => d['layers'] as never;
  const entity = (d: Record<string, unknown>): Record<string, unknown> =>
    Object.values(d['entities'] as Record<string, unknown>)[0] as never;

  it('a valid document with every field round-trips', () => {
    const { doc, line, layer } = withLine();
    const full = run(
      run(doc, 'update_layer', { id: layer, linetype: 'phantom', lineweight: 2, linetypeScale: 0.5, plot: false }),
      'set_entity_style',
      { entityIds: [line], linetype: 'dashdot', lineweight: 0.13 },
    );
    expect(deserializeDocument(serializeDocument(full))).toEqual(full);
  });

  it.each<[string, (d: Record<string, unknown>) => void, string]>([
    ['layer linetype', (d) => (layers(d)[D]!['linetype'] = 'wavy'), "layer 'layer-default': linetype must be"],
    ['layer lineweight', (d) => (layers(d)[D]!['lineweight'] = 0.4), 'lineweight must be one of'],
    ['layer scale', (d) => (layers(d)[D]!['linetypeScale'] = -1), 'linetypeScale must be'],
    ['layer plot', (d) => (layers(d)[D]!['plot'] = 'no'), 'plot must be a boolean'],
    ['layer colour', (d) => (layers(d)[D]!['color'] = 'red'), 'color must be a #rrggbb'],
    ['entity linetype', (d) => (entity(d)['linetype'] = 5), 'linetype must be'],
    ['entity lineweight', (d) => (entity(d)['lineweight'] = '0.5'), 'lineweight must be one of'],
    ['filters not a record', (d) => (d['layerFilters'] = []), 'layerFilters must be an object'],
    [
      'filter shape',
      (d) => (d['layerFilters'] = { f: { id: 'g', name: 'x', kind: 'group', layerIds: [] } }),
      'needs id (matching its key)',
    ],
    ['filter kind', (d) => (d['layerFilters'] = { f: { id: 'f', name: 'x', kind: 'other' } }), 'kind must be property | group'],
    [
      'group ids',
      (d) => (d['layerFilters'] = { f: { id: 'f', name: 'x', kind: 'group', layerIds: [3] } }),
      'layerIds must be an array of strings',
    ],
    [
      'group unknown layer',
      (d) => (d['layerFilters'] = { f: { id: 'f', name: 'x', kind: 'group', layerIds: ['ghost'] } }),
      "layerId 'ghost'",
    ],
    [
      'property pattern',
      (d) => (d['layerFilters'] = { f: { id: 'f', name: 'x', kind: 'property', namePattern: 'a'.repeat(300) } }),
      'namePattern must be',
    ],
    ['property colour', (d) => (d['layerFilters'] = { f: { id: 'f', name: 'x', kind: 'property', color: 'x' } }), 'color must be'],
    [
      'property flags',
      (d) => (d['layerFilters'] = { f: { id: 'f', name: 'x', kind: 'property', visible: 1, locked: 'y' } }),
      'visible must be a boolean',
    ],
  ])('rejects %s', (_label, edit, text) => {
    expect(() => deserializeDocument(raw(edit))).toThrow(text);
  });

  it('rejects bad per-view overrides', () => {
    const { doc, sheetId, viewId, layer } = (() => {
      let base = run(createEmptyDocument(), 'add_box', { size: [10, 10, 10] });
      const made = execute(base, 'create_sheet', { name: 'P', views: ['front'], title: 'T', date: '2026-01-02' });
      base = made.document;
      return { doc: base, sheetId: made.affected[0] as string, viewId: made.affected[1] as string, layer: D };
    })();
    const good = run(doc, 'set_viewport_layer_override', { sheetId, viewId, layerId: layer, lineweight: 0.5 });
    const tamper = (value: unknown): string => {
      const envelope = JSON.parse(serializeDocument(good)) as {
        document: { drawings: { sheets: Record<string, { views: Array<Record<string, unknown>> }> } };
      };
      (envelope.document.drawings.sheets[sheetId]!.views[0] as Record<string, unknown>)['layerOverrides'] = value;
      return JSON.stringify(envelope);
    };
    expect(() => deserializeDocument(tamper([]))).toThrow('layerOverrides must be an object');
    expect(() => deserializeDocument(tamper({ ghost: {} }))).toThrow('does not reference a known layer');
    expect(() => deserializeDocument(tamper({ [D]: 4 }))).toThrow('must be an object');
    expect(() => deserializeDocument(tamper({ [D]: { lineweight: 9, visible: 'x', color: 'z', linetype: 1 } }))).toThrow(
      'lineweight must be one of',
    );
    expect(deserializeDocument(serializeDocument(good))).toEqual(good);
  });
});
