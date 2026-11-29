/** export_dxf dimensions: DIMENSION entities per type (group codes), anonymous blocks, BLOCK_RECORD, DIMSTYLE, evaluated points, `dimensionsAs`. */
import { describe, expect, it } from 'vitest';
import { type CadDocument, type DimensionEntity } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { referenceDoc, withDimension } from '../../helpers/dimensionDraft';
import {
  type RawRecord,
  blockEntities,
  entitiesOf,
  first,
  markers,
  num,
  pairsOf,
  pointOf,
  sectionRecords,
  values,
} from '../../helpers/dxfRecords';

const exportDxf = (doc: CadDocument, params: object = {}): { dxf: string; summary: string } => {
  const result = execute(doc, 'export_dxf', params);
  return { dxf: (result.data as { dxf: string }).dxf, summary: result.summary };
};

/** The document with the dimensions of `specs`, and the DIMENSION records they export to (in order). */
function dimensioned(...specs: object[]): { doc: CadDocument; dxf: string; dims: RawRecord[] } {
  let doc = referenceDoc();
  for (const spec of specs) doc = withDimension(doc, spec).doc;
  const { dxf } = exportDxf(doc);
  return { doc, dxf, dims: entitiesOf(dxf, 'DIMENSION') };
}

const typeCode = (record: RawRecord): number => num(record, 70);

describe('DIMENSION group codes per type', () => {
  it('linear horizontal: type 0 (+32 +128), definition point on the dimension line, extension origins, rotation 0', () => {
    const { dims } = dimensioned({ dimensionKind: 'linear', entityIds: ['p1', 'p2'], offset: 3 });
    const [dim] = dims as [RawRecord];
    expect(typeCode(dim)).toBe(0 + 32 + 128);
    expect(markers(dim)).toEqual(['AcDbEntity', 'AcDbDimension', 'AcDbAlignedDimension', 'AcDbRotatedDimension']);
    expect(first(dim, 2)).toBe('*D1');
    expect(first(dim, 3)).toBe('Standard');
    expect(pointOf(dim, 10)).toEqual([10, 7, 0]);
    expect(pointOf(dim, 11)).toEqual([5, 7, 0]);
    expect(pointOf(dim, 13)).toEqual([0, 0, 0]);
    expect(pointOf(dim, 14)).toEqual([10, 4, 0]);
    expect(num(dim, 50)).toBe(0);
    expect(num(dim, 42)).toBe(10);
    expect(num(dim, 71)).toBe(5);
    expect(first(dim, 1)).toBeUndefined();
  });

  it('linear vertical: rotation 90, dimension line at max x + offset', () => {
    const { dims } = dimensioned({ dimensionKind: 'linear', entityIds: ['p1', 'p3'], offset: 2 });
    const [dim] = dims as [RawRecord];
    expect(num(dim, 50)).toBe(90);
    expect(pointOf(dim, 10)).toEqual([5, 10, 0]);
    expect(num(dim, 42)).toBe(10);
  });

  it('aligned: type 1 with no rotation, definition point offset perpendicular to the measured direction', () => {
    const { dims } = dimensioned({ dimensionKind: 'aligned', entityIds: ['p1', 'p2'], offset: 3 });
    const [dim] = dims as [RawRecord];
    expect(typeCode(dim)).toBe(1 + 32 + 128);
    expect(markers(dim)).toEqual(['AcDbEntity', 'AcDbDimension', 'AcDbAlignedDimension']);
    expect(first(dim, 50)).toBeUndefined();
    const length = Math.hypot(10, 4);
    const [x, y] = pointOf(dim, 10);
    expect(x).toBeCloseTo(10 + (-4 / length) * 3, 9);
    expect(y).toBeCloseTo(4 + (10 / length) * 3, 9);
    expect(num(dim, 42)).toBeCloseTo(length, 9);
  });

  it('radius: type 4, centre and the point on the circle at the leader angle, leader length 0', () => {
    const { dims } = dimensioned({ dimensionKind: 'radial', entityIds: ['c1'], offset: Math.PI / 4 });
    const [dim] = dims as [RawRecord];
    expect(typeCode(dim)).toBe(4 + 32 + 128);
    expect(markers(dim)).toEqual(['AcDbEntity', 'AcDbDimension', 'AcDbRadialDimension']);
    expect(pointOf(dim, 10)).toEqual([20, 20, 0]);
    const [x, y] = pointOf(dim, 15);
    expect(x).toBeCloseTo(20 + 5 * Math.SQRT1_2, 9);
    expect(y).toBeCloseTo(20 + 5 * Math.SQRT1_2, 9);
    expect(num(dim, 40)).toBe(0);
    expect(num(dim, 42)).toBe(5);
  });

  it('diameter: type 3, two opposite circle points', () => {
    const { dims } = dimensioned({ dimensionKind: 'diameter', entityIds: ['c1'] });
    const [dim] = dims as [RawRecord];
    expect(typeCode(dim)).toBe(3 + 32 + 128);
    expect(markers(dim)).toEqual(['AcDbEntity', 'AcDbDimension', 'AcDbDiametricDimension']);
    const [far, rim] = [pointOf(dim, 10), pointOf(dim, 15)];
    expect((far[0] + rim[0]) / 2).toBeCloseTo(20, 9);
    expect((far[1] + rim[1]) / 2).toBeCloseTo(20, 9);
    expect(Math.hypot(rim[0] - far[0], rim[1] - far[1])).toBeCloseTo(10, 9);
    expect(num(dim, 42)).toBe(10);
  });

  it('angular from two lines: type 2, both lines and a point on the arc', () => {
    const { dims } = dimensioned({ dimensionKind: 'angular', entityIds: ['l1', 'l2'] });
    const [dim] = dims as [RawRecord];
    expect(typeCode(dim)).toBe(2 + 32 + 128);
    expect(markers(dim)).toEqual(['AcDbEntity', 'AcDbDimension', 'AcDb2LineAngularDimension']);
    expect(pointOf(dim, 13)).toEqual([0, 0, 0]);
    expect(pointOf(dim, 14)).toEqual([10, 0, 0]);
    expect(pointOf(dim, 15)).toEqual([0, 0, 0]);
    expect(pointOf(dim, 10)).toEqual([0, 10, 0]);
    const arc = pointOf(dim, 16);
    expect(Math.hypot(arc[0], arc[1])).toBeCloseTo(5, 9);
    expect(arc[0]).toBeCloseTo(arc[1], 9);
    expect(num(dim, 42)).toBeCloseTo(90, 9);
  });

  it('angular from three points: type 5, vertex in group 15, arms in 13 / 14, arc point in 10', () => {
    const { dims } = dimensioned({ dimensionKind: 'angular', entityIds: ['p1', 'p2', 'p3'] });
    const [dim] = dims as [RawRecord];
    expect(typeCode(dim)).toBe(5 + 32 + 128);
    expect(markers(dim)).toEqual(['AcDbEntity', 'AcDbDimension', 'AcDb3PointAngularDimension']);
    expect(pointOf(dim, 15)).toEqual([0, 0, 0]);
    expect(pointOf(dim, 13)).toEqual([10, 4, 0]);
    expect(pointOf(dim, 14)).toEqual([3, 10, 0]);
    const expected = (Math.atan2(10, 3) - Math.atan2(4, 10)) * (180 / Math.PI);
    expect(num(dim, 42)).toBeCloseTo(expected, 9);
  });

  it('numbers the blocks *D1, *D2, … in dimension order and sets the entity layer, handle and owner', () => {
    const { dims } = dimensioned(
      { dimensionKind: 'linear', entityIds: ['p1', 'p2'] },
      { dimensionKind: 'radial', entityIds: ['c1'] },
      { dimensionKind: 'diameter', entityIds: ['c1'] },
    );
    expect(dims.map((dim) => first(dim, 2))).toEqual(['*D1', '*D2', '*D3']);
    for (const dim of dims) {
      expect(first(dim, 330)).toBe('1F');
      expect(first(dim, 8)).toBe('Layer 0');
      expect(first(dim, 5)).toMatch(/^[0-9A-F]+$/);
    }
  });
});

describe('anonymous blocks, BLOCK_RECORD and DIMSTYLE', () => {
  const { dxf, dims } = dimensioned(
    { dimensionKind: 'linear', entityIds: ['p1', 'p2'], offset: 3 },
    { dimensionKind: 'diameter', entityIds: ['c1'] },
    { dimensionKind: 'angular', entityIds: ['l1', 'l2'] },
  );

  it('has a BLOCK / ENDBLK per dimension, flagged anonymous, owned by a BLOCK_RECORD of the same name', () => {
    const records = sectionRecords(dxf, 'TABLES');
    const blockRecords = records.filter((record) => record.type === 'BLOCK_RECORD');
    for (const dim of dims) {
      const name = first(dim, 2) as string;
      const block = blockEntities(dxf, name);
      expect(block, name).toBeDefined();
      expect(num(block!.begin, 70)).toBe(1);
      const owner = blockRecords.find((record) => first(record, 2) === name);
      expect(owner, name).toBeDefined();
      const handle = first(owner!, 5);
      expect(first(block!.begin, 330)).toBe(handle);
      expect(first(block!.end, 330)).toBe(handle);
      for (const inner of block!.entities) expect(first(inner, 330)).toBe(handle);
    }
    expect(blockRecords.map((record) => first(record, 2))).toEqual(['*Model_Space', '*Paper_Space', '*D1', '*D2', '*D3']);
  });

  it('holds the evaluated strokes, closed arrowheads as SOLID and the text as MTEXT', () => {
    const [linear, diameter, angular] = dims.map((dim) =>
      blockEntities(dxf, first(dim, 2) as string)!.entities.map((record) => record.type),
    );
    // 2 extension lines + 1 dimension line + 2 open arrowheads of 2 strokes
    expect(linear).toEqual([...Array(7).fill('LINE'), 'MTEXT']);
    expect(diameter).toEqual([...Array(5).fill('LINE'), 'MTEXT']);
    expect(angular?.at(-1)).toBe('MTEXT');
    expect(angular?.filter((type) => type === 'LINE').length).toBeGreaterThan(30);
    const linearBlock = blockEntities(dxf, '*D1')!;
    const text = linearBlock.entities.at(-1) as RawRecord;
    expect(first(text, 1)).toBe('10.000');
    expect(num(text, 71)).toBe(5);
    expect(pointOf(text, 10)).toEqual([5, 7, 0]);
    expect(num(text, 40)).toBe(0.6);
  });

  it('writes closed arrowheads as filled SOLID entities and none for style none', () => {
    let doc = referenceDoc();
    const closed = execute(doc, 'create_dimension_style', { name: 'Closed', arrowStyle: 'closed', makeActive: true });
    doc = withDimension(closed.document, { dimensionKind: 'linear', entityIds: ['p1', 'p2'] }).doc;
    const block = blockEntities(exportDxf(doc).dxf, '*D1')!;
    expect(block.entities.map((record) => record.type)).toEqual(['LINE', 'LINE', 'LINE', 'SOLID', 'SOLID', 'MTEXT']);
    const bare = execute(referenceDoc(), 'create_dimension_style', { name: 'Bare', arrowStyle: 'none', makeActive: true });
    const none = withDimension(bare.document, { dimensionKind: 'radial', entityIds: ['c1'] }).doc;
    expect(blockEntities(exportDxf(none).dxf, '*D1')!.entities.map((record) => record.type)).toEqual(['LINE', 'MTEXT']);
  });

  it('lists the style every DIMENSION names in the DIMSTYLE table, with unique handles throughout', () => {
    const tables = sectionRecords(dxf, 'TABLES');
    const styles = tables.filter((record) => record.type === 'DIMSTYLE');
    expect(styles.map((record) => first(record, 2))).toEqual(['Standard']);
    for (const dim of dims) expect(styles.some((record) => first(record, 2) === first(dim, 3))).toBe(true);
    const pairs = pairsOf(dxf);
    const seedAt = pairs.findIndex(([, value]) => value === '$HANDSEED') + 1;
    const handles = pairs.filter(([code], index) => (code === 5 || code === 105) && index !== seedAt).map(([, value]) => value);
    expect(new Set(handles).size).toBe(handles.length);
    const seed = parseInt(pairs[seedAt]?.[1] ?? '', 16);
    expect(Math.max(...handles.map((handle) => parseInt(handle, 16)))).toBeLessThan(seed);
  });
});

describe('dimension styles, text overrides', () => {
  it('writes a DIMSTYLE per used llull style with the numbers of its fields, and none for an unused one', () => {
    let doc = referenceDoc();
    const created = execute(doc, 'create_dimension_style', {
      name: 'ISO 3.5',
      textHeight: 3.5,
      arrowSize: 2,
      arrowStyle: 'tick',
      extensionGap: 1,
      extensionBeyond: 2,
      precision: 3,
      angularPrecision: 2,
      decimalSeparator: ',',
      prefix: '~',
      suffix: ' mm',
    });
    doc = execute(created.document, 'create_dimension_style', { name: 'Unused' }).document;
    const styleId = (created.data as { styleId: string }).styleId;
    doc = withDimension(doc, { dimensionKind: 'linear', entityIds: ['p1', 'p2'], style: styleId }).doc;
    doc = withDimension(doc, { dimensionKind: 'linear', entityIds: ['p1', 'p3'] }).doc;
    const { dxf, dims } = { dxf: exportDxf(doc).dxf, dims: entitiesOf(exportDxf(doc).dxf, 'DIMENSION') };
    const styles = sectionRecords(dxf, 'TABLES').filter((record) => record.type === 'DIMSTYLE');
    expect(styles.map((record) => first(record, 2)).sort()).toEqual(['ISO 3.5', 'Standard']);
    expect(dims.map((dim) => first(dim, 3))).toEqual(['ISO 3.5', 'Standard']);
    const iso = styles.find((record) => first(record, 2) === 'ISO 3.5') as RawRecord;
    expect(markers(iso)).toEqual(['AcDbSymbolTableRecord', 'AcDbDimStyleTableRecord']);
    expect([140, 41, 142, 42, 44, 271, 179, 278].map((code) => num(iso, code))).toEqual([3.5, 2, 2, 1, 2, 3, 2, 44]);
    expect(first(iso, 3)).toBe('~<> mm');
    expect(values(iso, 1000)).toEqual(['dimstyle', 'arrow:tick']);
    const standard = styles.find((record) => first(record, 2) === 'Standard') as RawRecord;
    expect([140, 41, 271].map((code) => num(standard, code))).toEqual([0.6, 0.3, 3]);
    expect(first(standard, 3)).toBe('');
    const table = sectionRecords(dxf, 'TABLES').find((record) => record.type === 'TABLE' && first(record, 2) === 'DIMSTYLE') as RawRecord;
    expect(num(table, 71)).toBe(2);
  });

  it('keeps the plain AutoCAD STANDARD style when there is no dimension, and lets a llull style named Standard replace it', () => {
    const plain = exportDxf(referenceDoc()).dxf;
    expect(
      sectionRecords(plain, 'TABLES')
        .filter((record) => record.type === 'DIMSTYLE')
        .map((record) => num(record, 140)),
    ).toEqual([2.5]);
    const named = execute(referenceDoc(), 'create_dimension_style', { name: 'standard', textHeight: 1.5, makeActive: true });
    const doc = withDimension(named.document, { dimensionKind: 'radial', entityIds: ['c1'] }).doc;
    const styles = sectionRecords(exportDxf(doc).dxf, 'TABLES').filter((record) => record.type === 'DIMSTYLE');
    expect(styles.map((record) => [first(record, 2), num(record, 140)])).toEqual([['standard', 1.5]]);
  });

  it('writes group 1 only where AutoCAD would not reproduce the text: label, tolerance, radius, own precision', () => {
    const { dims } = dimensioned(
      { dimensionKind: 'linear', entityIds: ['p1', 'p2'] },
      { dimensionKind: 'linear', entityIds: ['p1', 'p2'], label: '2x <> TYP' },
      { dimensionKind: 'linear', entityIds: ['p1', 'p2'], tolerance: '±0.1' },
      { dimensionKind: 'linear', entityIds: ['p1', 'p2'], precision: 1 },
      { dimensionKind: 'radial', entityIds: ['c1'] },
      { dimensionKind: 'diameter', entityIds: ['c1'] },
    );
    expect(dims.map((dim) => first(dim, 1))).toEqual([undefined, '2x <> TYP', '<> \\U+00B10.1', '10.0', '5.000', undefined]);
  });

  it('gives the text of the block as llull draws it (Ø on a diameter)', () => {
    const { dxf, dims } = dimensioned({ dimensionKind: 'diameter', entityIds: ['c1'], precision: 1 });
    const block = blockEntities(dxf, first(dims[0] as RawRecord, 2) as string)!;
    expect(first(block.entities.at(-1) as RawRecord, 1)).toBe('\\U+00D810.0');
  });

  it('declares a style by its llull name, sanitised and unique, with the document precision as DIMDEC', () => {
    let doc = referenceDoc();
    const a = execute(doc, 'create_dimension_style', { name: 'A:B' });
    const b = execute(a.document, 'create_dimension_style', { name: 'a_b' });
    doc = b.document;
    doc = withDimension(doc, { dimensionKind: 'radial', entityIds: ['c1'], style: (a.data as { styleId: string }).styleId }).doc;
    doc = withDimension(doc, { dimensionKind: 'radial', entityIds: ['c1'], style: (b.data as { styleId: string }).styleId }).doc;
    const names = sectionRecords(exportDxf(doc).dxf, 'TABLES')
      .filter((record) => record.type === 'DIMSTYLE')
      .map((record) => first(record, 2));
    expect(names).toEqual(['Standard', 'A_B', 'a_b_2']);
  });
});

describe('evaluated points', () => {
  it('follows the geometry the dimension references (a moved polyline vertex), not its first points', () => {
    let doc = referenceDoc();
    const drawn = execute(doc, 'draw_polyline', {
      points: [
        [0, 0],
        [10, 0],
        [10, 6],
      ],
    });
    doc = drawn.document;
    const poly = drawn.affected[0] as string;
    const dimension = withDimension(doc, {
      dimensionKind: 'aligned',
      refs: [
        { entityId: poly, feature: 'vertex', index: 0 },
        { entityId: poly, feature: 'vertex', index: 2 },
      ],
      offset: 1,
    });
    const moved = execute(dimension.doc, 'edit_vertices', { id: poly, ops: [{ op: 'move', index: 2, to: [20, 0] }] });
    const record = entitiesOf(exportDxf(moved.document).dxf, 'DIMENSION')[0] as RawRecord;
    expect(pointOf(record, 14)).toEqual([20, 0, 0]);
    expect(num(record, 42)).toBe(20);
  });

  it('exports a broken dimension from its stored anchors and says so', () => {
    const doc = withDimension(referenceDoc(), {
      dimensionKind: 'linear',
      refs: [
        { entityId: 'p1', feature: 'self' },
        { entityId: 'p2', feature: 'self' },
      ],
    }).doc;
    const deleted = execute(doc, 'delete_entities', { ids: ['p2'] }).document;
    const out = exportDxf(deleted);
    expect(out.summary).toContain('DIMENSION_BROKEN_ANCHORED');
    expect(pointOf(entitiesOf(out.dxf, 'DIMENSION')[0] as RawRecord, 14)).toEqual([10, 4, 0]);
  });

  it('puts a dimension on the elevation of its references', () => {
    const doc = referenceDoc();
    const lifted: CadDocument = {
      ...doc,
      entities: {
        ...doc.entities,
        p1: { ...(doc.entities['p1'] as object), position: [0, 0, 7] } as never,
        p2: { ...(doc.entities['p2'] as object), position: [10, 4, 7] } as never,
      },
    };
    const record = entitiesOf(
      exportDxf(withDimension(lifted, { dimensionKind: 'linear', entityIds: ['p1', 'p2'] }).doc).dxf,
      'DIMENSION',
    )[0] as RawRecord;
    expect(num(record, 30)).toBe(7);
    expect(num(record, 33)).toBe(7);
  });
});

describe('dimensionsAs', () => {
  const doc = withDimension(referenceDoc(), { dimensionKind: 'linear', entityIds: ['p1', 'p2'], offset: 3 }).doc;

  it('exploded writes LINEs and a TEXT, no DIMENSION, no block, and the summary says not associative', () => {
    const out = exportDxf(doc, { dimensionsAs: 'exploded' });
    expect(entitiesOf(out.dxf, 'DIMENSION')).toHaveLength(0);
    expect(entitiesOf(out.dxf, 'LINE').length).toBeGreaterThan(2 + 3);
    expect(entitiesOf(out.dxf, 'TEXT')).toHaveLength(1);
    expect(blockEntities(out.dxf, '*D1')).toBeUndefined();
    expect(out.summary).toContain('1 dimension(s) written as lines + text (not associative)');
  });

  it('defaults to DIMENSION entities and counts the entity, not its block content', () => {
    const out = exportDxf(doc);
    expect(entitiesOf(out.dxf, 'DIMENSION')).toHaveLength(1);
    expect(entitiesOf(out.dxf, 'LINE')).toHaveLength(2);
    expect(out.summary).toContain('1 dimension(s) written as DIMENSION entities with anonymous blocks');
    expect(out.summary).toContain('as 7 DXF entities');
    expect(exportDxf(doc, { dimensionsAs: 'entities' }).dxf).toBe(out.dxf);
  });

  it('refuses an unknown mode and leaves the document untouched', () => {
    const result = execute(doc, 'export_dxf', { dimensionsAs: 'blocks' });
    expect(result.summary).toContain('invalid params');
    expect(result.document).toBe(doc);
  });

  it('falls back to lines + text for two coincident points (no DIMENSION definition)', () => {
    const base = referenceDoc();
    const twin: CadDocument = {
      ...base,
      entities: { ...base.entities, p2: { ...(base.entities['p2'] as object), position: [0, 0, 0] } as never },
    };
    const out = exportDxf(withDimension(twin, { dimensionKind: 'linear', entityIds: ['p1', 'p2'] }).doc);
    expect(entitiesOf(out.dxf, 'DIMENSION')).toHaveLength(0);
    expect(entitiesOf(out.dxf, 'TEXT')).toHaveLength(1);
  });

  it('is pure', () => {
    const snapshot = JSON.stringify(doc);
    exportDxf(doc);
    expect(JSON.stringify(doc)).toBe(snapshot);
    expect((doc.entities[Object.keys(doc.entities).at(-1) as string] as DimensionEntity).kind).toBe('dimension');
  });
});
