/** import_dxf DIMENSION: round trip of export_dxf dimensions (kind, evaluated drawing, text, style by name), foreign files, fallbacks to the block geometry. */
import { describe, expect, it } from 'vitest';
import { type CadDocument, type DimensionEntity, createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { dimensionDrawing, dimensionStyleOf, dimensionText } from '@core/geometry/dimensionAnnotation';
import { resolveDimensionTargets } from '@core/geometry/dimensionRefs';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { MAX_IMPORTED_DIMENSION_STYLES } from '@core/commands/exchange/dxfDimensionImport';
import { referenceDoc, withDimension } from '../../helpers/dimensionDraft';

const exportDxf = (doc: CadDocument): string => (execute(doc, 'export_dxf', {}).data as { dxf: string }).dxf;
const importInto = (doc: CadDocument, text: string, params: object = {}): ReturnType<typeof execute> =>
  execute(doc, 'import_dxf', { text, ...params });
const dimensionsOf = (doc: CadDocument): DimensionEntity[] =>
  doc.order.map((id) => doc.entities[id]).filter((entity): entity is DimensionEntity => entity?.kind === 'dimension');

/** What the dimension draws: value, text, strokes and the label anchor. */
function drawn(doc: CadDocument, dimension: DimensionEntity): { value: number; text: string; segments: number[][][]; textAt: number[] } {
  const targets = resolveDimensionTargets(
    dimension.entityIds.map((id) => doc.entities[id]),
    dimension,
  );
  const style = dimensionStyleOf(doc, dimension);
  const drawing = dimensionDrawing(dimension.dimensionKind, targets, dimension.offset ?? 5, style.arrowSize ?? 0.3, style);
  if (drawing === null) throw new Error(`dimension ${dimension.id} draws nothing`);
  return {
    value: drawing.value,
    text: dimensionText(dimension, drawing.value, doc.displayPrecision, style),
    segments: drawing.segments.map((segment) => segment.map((point) => [...point])),
    textAt: [...drawing.textAt],
  };
}

const SPECS: Array<[string, object]> = [
  ['linear horizontal', { dimensionKind: 'linear', entityIds: ['p1', 'p2'], offset: 3 }],
  ['linear vertical', { dimensionKind: 'linear', entityIds: ['p1', 'p3'], offset: -2 }],
  ['linear, dimension line below', { dimensionKind: 'linear', entityIds: ['p1', 'p2'], offset: -4 }],
  ['aligned', { dimensionKind: 'aligned', entityIds: ['p1', 'p2'], offset: 3 }],
  ['aligned, other side', { dimensionKind: 'aligned', entityIds: ['p2', 'p1'], offset: 3 }],
  ['radius', { dimensionKind: 'radial', entityIds: ['c1'], offset: 1 }],
  ['diameter', { dimensionKind: 'diameter', entityIds: ['c1'], offset: 2.5 }],
  ['angular, two lines', { dimensionKind: 'angular', entityIds: ['l1', 'l2'], offset: 7 }],
  ['angular, default arc', { dimensionKind: 'angular', entityIds: ['l1', 'l2'] }],
  ['angular, three points', { dimensionKind: 'angular', entityIds: ['p1', 'p2', 'p3'], offset: 6 }],
];

describe('round trip: export_dxf -> import_dxf', () => {
  it.each(SPECS)('%s: comes back as a free dimension of the same kind that draws the same', (_name, spec) => {
    const original = withDimension(referenceDoc(), spec);
    const before = original.doc.entities[original.id] as DimensionEntity;
    const result = importInto(createEmptyDocument(), exportDxf(original.doc));
    const [back, ...rest] = dimensionsOf(result.document);
    expect(rest).toHaveLength(0);
    expect(back?.dimensionKind).toBe(before.dimensionKind);
    expect(back?.entityIds).toEqual([]);
    expect(result.affected).toContain(back?.id);
    const [was, now] = [drawn(original.doc, before), drawn(result.document, back as DimensionEntity)];
    expect(now.value).toBeCloseTo(was.value, 9);
    expect(now.text).toBe(was.text);
    now.segments.forEach((segment, index) =>
      segment.forEach((point, at) =>
        point.forEach((value, axis) => expect(value).toBeCloseTo(was.segments[index]?.[at]?.[axis] ?? Number.NaN, 8)),
      ),
    );
    expect(now.segments).toHaveLength(was.segments.length);
    expect(now.textAt[0]).toBeCloseTo(was.textAt[0] as number, 8);
    expect(now.textAt[1]).toBeCloseTo(was.textAt[1] as number, 8);
    expect(result.summary).toContain('1 dimension');
  });

  it('keeps a label with <> and a tolerance as the label text, and the layer', () => {
    let doc = withDimension(referenceDoc(), { dimensionKind: 'linear', entityIds: ['p1', 'p2'], label: '2x <> TYP' }).doc;
    doc = withDimension(doc, { dimensionKind: 'linear', entityIds: ['p1', 'p3'], tolerance: '±0.1' }).doc;
    doc = withDimension(doc, { dimensionKind: 'radial', entityIds: ['c1'] }).doc;
    const back = dimensionsOf(importInto(createEmptyDocument(), exportDxf(doc)).document);
    expect(back.map((dimension) => dimension.label)).toEqual(['2x <> TYP', '<> ±0.1', '5.000']);
    const texts = back.map((dimension) => drawn(importInto(createEmptyDocument(), exportDxf(doc)).document, dimension).text);
    expect(texts).toEqual(['2x 10.000 TYP', '10.000 ±0.1', '5.000']);
  });

  it('restores the elevation of the dimension', () => {
    const base = referenceDoc();
    const lifted: CadDocument = {
      ...base,
      entities: {
        ...base.entities,
        p1: { ...(base.entities['p1'] as object), position: [0, 0, 7] } as never,
        p2: { ...(base.entities['p2'] as object), position: [10, 4, 7] } as never,
      },
    };
    const doc = withDimension(lifted, { dimensionKind: 'aligned', entityIds: ['p1', 'p2'] }).doc;
    const [back] = dimensionsOf(importInto(createEmptyDocument(), exportDxf(doc)).document);
    expect(back?.anchors).toEqual([
      { shape: 'point', at: [0, 0, 7] },
      { shape: 'point', at: [10, 4, 7] },
    ]);
  });

  it('converts lengths and keeps angles when the units differ (metres into a millimetre document)', () => {
    const metres: CadDocument = { ...referenceDoc(), units: 'm' };
    let doc = withDimension(metres, { dimensionKind: 'linear', entityIds: ['p1', 'p2'], offset: 3 }).doc;
    doc = withDimension(doc, { dimensionKind: 'radial', entityIds: ['c1'], offset: 1 }).doc;
    doc = withDimension(doc, { dimensionKind: 'angular', entityIds: ['l1', 'l2'], offset: 7 }).doc;
    const [linear, radial, angular] = dimensionsOf(importInto(createEmptyDocument(), exportDxf(doc)).document);
    expect(linear?.offset).toBeCloseTo(3000, 6);
    expect(linear?.anchors?.[1]).toEqual({ shape: 'point', at: [10000, 4000, 0] });
    expect(radial?.offset).toBeCloseTo(1, 12);
    expect(radial?.anchors?.[0]).toMatchObject({ shape: 'circle', center: [20000, 20000, 0] });
    expect((radial?.anchors?.[0] as { radius: number }).radius).toBeCloseTo(5000, 9);
    expect(angular?.offset).toBeCloseTo(7000, 6);
  });

  it('does not import the block of a mapped dimension a second time as lines or text', () => {
    const doc = withDimension(referenceDoc(), { dimensionKind: 'diameter', entityIds: ['c1'] }).doc;
    const kinds = Object.values(importInto(createEmptyDocument(), exportDxf(doc)).document.entities).map((entity) => entity.kind);
    expect(kinds.filter((kind) => kind === 'text')).toHaveLength(0);
    expect(kinds.filter((kind) => kind === 'line')).toHaveLength(2);
    expect(kinds.filter((kind) => kind === 'dimension')).toHaveLength(1);
  });
});

describe('dimension styles by name', () => {
  const styled = (settings: object): { doc: CadDocument; styleId: string } => {
    const created = execute(referenceDoc(), 'create_dimension_style', { name: 'ISO 3.5', ...settings });
    const styleId = (created.data as { styleId: string }).styleId;
    return { doc: withDimension(created.document, { dimensionKind: 'linear', entityIds: ['p1', 'p2'], style: styleId }).doc, styleId };
  };
  const full = {
    textHeight: 3.5,
    arrowSize: 2,
    arrowStyle: 'open',
    extensionGap: 1,
    extensionBeyond: 2,
    precision: 3,
    angularPrecision: 2,
    decimalSeparator: ',',
    prefix: '~',
    suffix: ' mm',
  };

  it('creates the style from the DIMSTYLE record when the document has none of that name', () => {
    const { doc } = styled(full);
    const result = importInto(createEmptyDocument(), exportDxf(doc));
    const [back] = dimensionsOf(result.document);
    const styles = Object.values(result.document.dimensionStyles ?? {});
    expect(styles).toHaveLength(1);
    expect(styles[0]).toMatchObject({ name: 'ISO 3.5', ...full });
    expect(back?.styleId).toBe(styles[0]?.id);
    expect(result.summary).toContain('1 dimension style(s) created from DIMSTYLE');
  });

  it.each(['tick', 'closed', 'dot', 'none'])('keeps the arrow shape %s through the LLULL data of the DIMSTYLE', (arrowStyle) => {
    const { doc } = styled({ arrowStyle });
    const [style] = Object.values(importInto(createEmptyDocument(), exportDxf(doc)).document.dimensionStyles ?? {});
    expect(style?.arrowStyle).toBe(arrowStyle);
  });

  it('uses the document style of the same name (case-insensitive) instead of creating one', () => {
    const { doc } = styled(full);
    const target = execute(createEmptyDocument(), 'create_dimension_style', { name: 'iso 3.5', textHeight: 9 });
    const existing = (target.data as { styleId: string }).styleId;
    const result = importInto(target.document, exportDxf(doc));
    expect(Object.keys(result.document.dimensionStyles ?? {})).toEqual([existing]);
    expect(dimensionsOf(result.document)[0]?.styleId).toBe(existing);
    expect(result.summary).not.toContain('created from DIMSTYLE');
  });

  it('scales the style lengths with the units and leaves decimals alone', () => {
    const { doc } = styled(full);
    const [style] = Object.values(importInto(createEmptyDocument(), exportDxf({ ...doc, units: 'cm' })).document.dimensionStyles ?? {});
    expect(style).toMatchObject({ textHeight: 35, arrowSize: 20, extensionGap: 10, extensionBeyond: 20, precision: 3 });
  });

  it('gives an unstyled dimension the Standard style the export wrote (renderer defaults as numbers)', () => {
    const doc = withDimension(referenceDoc(), { dimensionKind: 'radial', entityIds: ['c1'] }).doc;
    const result = importInto(createEmptyDocument(), exportDxf(doc));
    const [style] = Object.values(result.document.dimensionStyles ?? {});
    expect(style).toMatchObject({ name: 'Standard', textHeight: 0.6, arrowSize: 0.3, precision: 3 });
  });
});

const groups = (...flat: Array<string | number>): string => flat.join('\n') + '\n';
const file = (entities: string, tables = '', blocks = ''): string =>
  groups(0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC') +
  (tables === '' ? '' : groups(0, 'SECTION', 2, 'TABLES') + tables + groups(0, 'ENDSEC')) +
  (blocks === '' ? '' : groups(0, 'SECTION', 2, 'BLOCKS') + blocks + groups(0, 'ENDSEC')) +
  groups(0, 'SECTION', 2, 'ENTITIES') +
  entities +
  groups(0, 'ENDSEC', 0, 'EOF');
const dimensionHead = (block: string, type: number): string =>
  groups(0, 'DIMENSION', 8, 'DIM', 2, block, 10, 0, 20, 0, 30, 0, 11, 1, 21, 1, 70, type, 3, 'Foreign');
const block = (name: string, body: string): string => groups(0, 'BLOCK', 2, name, 70, 1, 10, 0, 20, 0, 30, 0) + body + groups(0, 'ENDBLK');
const blockLine = groups(0, 'LINE', 8, '0', 10, 0, 20, 0, 11, 4, 21, 0);
const blockText = groups(0, 'MTEXT', 8, '0', 10, 2, 20, 1, 40, 0.5, 1, '4.0');

describe('foreign files', () => {
  it('reads a foreign dimension (rotated horizontal, DIMSTYLE with DIMSCALE 2, DIMPOST, comma separator) and maps the style by name', () => {
    const tables = groups(
      0,
      'TABLE',
      2,
      'DIMSTYLE',
      0,
      'DIMSTYLE',
      2,
      'Foreign',
      40,
      2,
      140,
      1.25,
      41,
      1,
      42,
      0.5,
      44,
      0.75,
      271,
      1,
      179,
      2,
      278,
      44,
      3,
      'R<> mm',
      0,
      'ENDTAB',
    );
    const entity = dimensionHead('*D1', 32) + groups(13, 0, 23, 0, 33, 0, 14, 8, 24, 1, 34, 0, 50, 0, 1, 'TYP <>') + '';
    const result = importInto(createEmptyDocument(), file(entity.replace('10\n0\n20\n0\n30\n0', '10\n8\n20\n3\n30\n0'), tables));
    const [dimension] = dimensionsOf(result.document);
    expect(dimension).toMatchObject({ dimensionKind: 'linear', label: 'TYP <>', offset: 2 });
    expect(dimension?.anchors).toEqual([
      { shape: 'point', at: [0, 0, 0] },
      { shape: 'point', at: [8, 1, 0] },
    ]);
    const [style] = Object.values(result.document.dimensionStyles ?? {});
    expect(style).toMatchObject({
      name: 'Foreign',
      textHeight: 2.5,
      arrowSize: 2,
      extensionGap: 1,
      extensionBeyond: 1.5,
      precision: 1,
      angularPrecision: 2,
      decimalSeparator: ',',
      prefix: 'R',
      suffix: ' mm',
      arrowStyle: 'closed',
    });
    expect(dimension?.styleId).toBe(style?.id);
  });

  it('reads DIMTSZ as a tick, DIMASZ 0 as none, and a dimension whose DIMSTYLE is not in the file without a style', () => {
    const tick = groups(0, 'TABLE', 2, 'DIMSTYLE', 0, 'DIMSTYLE', 2, 'Foreign', 142, 2, 0, 'DIMSTYLE', 2, 'Quiet', 41, 0, 0, 'ENDTAB');
    const entity = (name: string): string =>
      groups(0, 'DIMENSION', 8, 'D', 2, '*D1', 10, 0, 20, 5, 70, 0, 3, name, 13, 0, 23, 0, 14, 4, 24, 0, 50, 0);
    const styleOf = (name: string): { arrowStyle?: string; id?: string } | undefined =>
      Object.values(importInto(createEmptyDocument(), file(entity(name), tick)).document.dimensionStyles ?? {})[0];
    expect(styleOf('Foreign')?.arrowStyle).toBe('tick');
    expect(styleOf('Quiet')?.arrowStyle).toBe('none');
    const loose = importInto(createEmptyDocument(), file(entity('Missing')));
    expect(dimensionsOf(loose.document)[0]?.styleId).toBeUndefined();
    expect(loose.document.dimensionStyles).toBeUndefined();
  });

  it('reads radius, diameter, 2-line and 3-point angular dimensions at their definition points', () => {
    const radius = groups(0, 'DIMENSION', 8, 'D', 2, '*D1', 10, 5, 20, 5, 70, 4, 15, 8, 25, 9);
    const diameter = groups(0, 'DIMENSION', 8, 'D', 2, '*D2', 10, 0, 20, 0, 70, 3, 15, 6, 25, 0);
    const angular2 = groups(0, 'DIMENSION', 8, 'D', 2, '*D3', 10, 0, 20, 8, 70, 2, 13, 0, 23, 0, 14, 8, 24, 0, 15, 0, 25, 0, 16, 3, 26, 3);
    const angular3 = groups(0, 'DIMENSION', 8, 'D', 2, '*D4', 10, 3, 20, 3, 70, 5, 13, 8, 23, 0, 14, 0, 24, 8, 15, 0, 25, 0);
    const [r, d, a2, a3] = dimensionsOf(importInto(createEmptyDocument(), file(radius + diameter + angular2 + angular3)).document);
    expect(r?.anchors).toEqual([{ shape: 'circle', center: [5, 5, 0], radius: 5 }]);
    expect(r?.offset).toBeCloseTo(Math.atan2(4, 3), 12);
    expect(d?.anchors).toEqual([{ shape: 'circle', center: [3, 0, 0], radius: 3 }]);
    expect(d?.offset).toBeCloseTo(1e-9, 12);
    expect(a2?.anchors).toEqual([
      { shape: 'segment', from: [0, 0, 0], to: [8, 0, 0] },
      { shape: 'segment', from: [0, 0, 0], to: [0, 8, 0] },
    ]);
    expect(a2?.offset).toBeCloseTo(Math.hypot(3, 3), 12);
    expect(a3?.anchors).toEqual([
      { shape: 'point', at: [0, 0, 0] },
      { shape: 'point', at: [8, 0, 0] },
      { shape: 'point', at: [0, 8, 0] },
    ]);
    expect(a3?.offset).toBeCloseTo(Math.hypot(3, 3), 12);
  });

  it('imports an ordinate dimension (type 6), an oblique rotated one and a mismatched horizontal one as the lines and text of their block', () => {
    const blocks = block('*D1', blockLine + blockText) + block('*D2', blockLine) + block('*D3', blockText);
    const ordinate = dimensionHead('*D1', 6 + 32) + groups(13, 0, 23, 0, 14, 4, 24, 0);
    const oblique = dimensionHead('*D2', 32) + groups(13, 0, 23, 0, 14, 4, 24, 0, 50, 30);
    const crooked = dimensionHead('*D3', 32) + groups(13, 0, 23, 0, 14, 1, 24, 9, 50, 0);
    const result = importInto(createEmptyDocument(), file(ordinate + oblique + crooked, '', blocks));
    expect(dimensionsOf(result.document)).toHaveLength(0);
    expect(Object.values(result.document.entities).map((entity) => entity.kind)).toEqual(['line', 'text', 'line', 'text']);
    expect(result.summary).toContain('3 DIMENSION(s) llull cannot represent');
  });

  it('skips a dimension that has no block and no mapping, named in the summary', () => {
    const entity = dimensionHead('*D9', 6 + 32);
    const keep = groups(0, 'LINE', 8, '0', 10, 0, 20, 0, 11, 1, 21, 1);
    const result = importInto(createEmptyDocument(), file(entity + keep));
    expect(result.summary).toContain('skipped 1 DIMENSION');
    expect(Object.values(result.document.entities).map((entity) => entity.kind)).toEqual(['line']);
    const nothing = importInto(createEmptyDocument(), file(entity));
    expect(nothing.affected).toEqual([]);
    expect(nothing.summary).toContain('nothing importable');
  });

  it('explodes only the dimension, keeps the layer filter and places an inserted dimension through its block transform', () => {
    const blocks = block('PLAN', groups(0, 'DIMENSION', 8, '0', 2, '*D1', 10, 0, 20, 3, 70, 32, 13, 0, 23, 0, 14, 4, 24, 0, 50, 0));
    const insert = groups(0, 'INSERT', 8, 'PLACED', 2, 'PLAN', 10, 100, 20, 50, 30, 0, 41, 2, 42, 2, 43, 2);
    const result = importInto(createEmptyDocument(), file(insert, '', blocks));
    const [dimension] = dimensionsOf(result.document);
    expect(dimension?.anchors).toEqual([
      { shape: 'point', at: [100, 50, 0] },
      { shape: 'point', at: [108, 50, 0] },
    ]);
    expect(dimension?.offset).toBe(6);
    const filtered = importInto(createEmptyDocument(), file(insert, '', blocks), { layers: ['OTHER'] });
    expect(filtered.affected).toEqual([]);
  });

  it('turns a mirrored insert of a dimension into its block geometry (llull has no mirrored dimension)', () => {
    const inner = groups(0, 'DIMENSION', 8, '0', 2, '*D1', 10, 0, 20, 3, 70, 32, 13, 0, 23, 0, 14, 4, 24, 0, 50, 0);
    const blocks = block('PLAN', inner) + block('*D1', blockLine);
    const mirrored = groups(0, 'INSERT', 8, '0', 2, 'PLAN', 10, 0, 20, 0, 41, -1, 42, 1);
    const result = importInto(createEmptyDocument(), file(mirrored, '', blocks));
    expect(dimensionsOf(result.document)).toHaveLength(0);
    expect(Object.values(result.document.entities).map((entity) => entity.kind)).toEqual(['line']);
  });

  it('refuses coincident points, a zero radius and parallel angular lines (block geometry instead)', () => {
    const blocks = block('*D1', blockLine) + block('*D2', blockLine) + block('*D3', blockLine) + block('*D4', blockLine);
    const same = groups(0, 'DIMENSION', 8, 'D', 2, '*D1', 70, 0, 13, 1, 23, 1, 14, 1, 24, 1, 50, 0);
    const flat = groups(0, 'DIMENSION', 8, 'D', 2, '*D2', 10, 4, 20, 4, 70, 4, 15, 4, 25, 4);
    const parallel = groups(0, 'DIMENSION', 8, 'D', 2, '*D3', 10, 0, 20, 1, 70, 2, 13, 0, 23, 0, 14, 5, 24, 0, 15, 0, 25, 1, 16, 2, 26, 2);
    const vertex = groups(0, 'DIMENSION', 8, 'D', 2, '*D4', 10, 1, 20, 1, 70, 5, 13, 1, 23, 1, 14, 5, 24, 0, 15, 1, 25, 1);
    const result = importInto(createEmptyDocument(), file(same + flat + parallel + vertex, '', blocks));
    expect(dimensionsOf(result.document)).toHaveLength(0);
    expect(result.summary).toContain('4 DIMENSION(s) llull cannot represent');
  });

  it('keeps long text bounded and decodes control codes in the label', () => {
    const entity = dimensionHead('*D1', 32) + groups(13, 0, 23, 0, 14, 4, 24, 0, 50, 0, 1, `%%c${'x'.repeat(5000)}`);
    const [dimension] = dimensionsOf(importInto(createEmptyDocument(), file(entity)).document);
    expect(dimension?.label?.length).toBe(1000);
    expect(dimension?.label?.startsWith('Ø')).toBe(true);
  });

  it('counts an overflowing dimension (non-finite after unit conversion) instead of importing it', () => {
    const entity = dimensionHead('*D1', 32) + groups(13, 0, 23, 0, 14, '1e308', 24, 0, 50, 0);
    const result = importInto(createEmptyDocument(), file(entity), { sourceUnit: 'm' });
    expect(result.affected).toEqual([]);
  });

  it('stays a valid document: every imported dimension and style survives save and load validation', () => {
    let doc = referenceDoc();
    for (const [, spec] of SPECS) doc = withDimension(doc, spec).doc;
    const styled = execute(doc, 'create_dimension_style', { name: 'ISO', textHeight: 2, arrowStyle: 'tick' });
    doc = withDimension(styled.document, {
      dimensionKind: 'radial',
      entityIds: ['c1'],
      style: (styled.data as { styleId: string }).styleId,
    }).doc;
    const imported = importInto(createEmptyDocument(), exportDxf(doc)).document;
    const loaded = deserializeDocument(serializeDocument(imported));
    expect(dimensionsOf(loaded)).toHaveLength(SPECS.length + 1);
    expect(loaded.dimensionStyles).toEqual(imported.dimensionStyles);
  });

  it('creates at most the capped number of styles from DIMSTYLE records; the rest of the dimensions stay unstyled', () => {
    const count = MAX_IMPORTED_DIMENSION_STYLES + 20;
    const tables = Array.from({ length: count }, (_, k) => groups(0, 'DIMSTYLE', 2, `S${k}`, 140, 2)).join('');
    const entities = Array.from({ length: count }, (_, k) =>
      groups(0, 'DIMENSION', 8, 'D', 2, `*D${k}`, 70, 0, 3, `S${k}`, 10, 0, 20, 5, 13, 0, 23, 0, 14, 4, 24, 0, 50, 0),
    ).join('');
    const result = importInto(createEmptyDocument(), file(entities, groups(0, 'TABLE', 2, 'DIMSTYLE') + tables + groups(0, 'ENDTAB')));
    expect(dimensionsOf(result.document)).toHaveLength(count);
    expect(Object.keys(result.document.dimensionStyles ?? {})).toHaveLength(MAX_IMPORTED_DIMENSION_STYLES);
    expect(dimensionsOf(result.document).filter((dimension) => dimension.styleId === undefined)).toHaveLength(20);
  });

  it('keeps the block geometry when the arc point of an angular dimension lies outside the minor sector between its arms', () => {
    const blocks = block('*D1', blockLine) + block('*D2', blockLine);
    const lines = groups(0, 'DIMENSION', 8, 'D', 2, '*D1', 10, 0, 20, 8, 70, 2, 13, 0, 23, 0, 14, 8, 24, 0, 15, 0, 25, 0, 16, -3, 26, -3);
    const points = groups(0, 'DIMENSION', 8, 'D', 2, '*D2', 10, -3, 20, -3, 70, 5, 13, 8, 23, 0, 14, 0, 24, 8, 15, 0, 25, 0);
    const result = importInto(createEmptyDocument(), file(lines + points, '', blocks));
    expect(dimensionsOf(result.document)).toHaveLength(0);
    expect(result.summary).toContain('2 DIMENSION(s) llull cannot represent');
  });

  it('import_survey_dxf does not sample the block of an unreadable dimension (ordinate)', () => {
    const blocks = block('*D1', groups(0, 'POINT', 8, '0', 10, 1, 20, 2, 30, 5) + blockLine);
    const result = execute(createEmptyDocument(), 'import_survey_dxf', { text: file(dimensionHead('*D1', 6 + 32), '', blocks) });
    expect(result.affected).toEqual([]);
  });
});
