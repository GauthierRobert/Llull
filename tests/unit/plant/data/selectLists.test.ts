/** import_select_list (S3P-REF-04, S3P-REF-02): project select lists, validated assignment, A / M / D bulkload flags, in-use protection. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { getPlantData } from '@aec/plant/data/model';
import { plantDataErrors } from '@aec/plant/data/validate';
import { apply, data as dataOf, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { addEquipment, hierarchyDocument } from './dataFixtures';

const FLUIDS = [
  { code: 'P', label: 'Process' },
  { code: 'CW', label: 'Cooling water' },
  { code: 'HO', label: 'Hot oil' },
];

function classDoc(): ReturnType<typeof hierarchyDocument> {
  let doc = apply(hierarchyDocument(), 'import_select_list', { id: 'FluidCode', title: 'Fluid codes', rows: FLUIDS });
  doc = apply(doc, 'define_plant_class', {
    name: 'ServicePump',
    classCode: 'PP',
    tagFormat: '{classCode}-{seq}',
    properties: [{ name: 'FluidCode', type: 'text', selectList: 'FluidCode' }],
  });
  return doc;
}

function withPump(): { doc: ReturnType<typeof hierarchyDocument>; id: string } {
  const { doc, id } = addEquipment(classDoc(), { mark: 'tmp-1' });
  const assigned = apply(doc, 'assign_plant_object', {
    target: id,
    className: 'ServicePump',
    hierarchy: 'U10',
    tagFields: { seq: 1 },
    properties: { FluidCode: 'CW' },
  });
  return { doc: assigned, id };
}

describe('import_select_list', () => {
  it('creates a list from rows and reports it', () => {
    const result = ok(hierarchyDocument(), 'import_select_list', { id: 'FluidCode', title: 'Fluid codes', rows: FLUIDS });
    expect(result.data).toMatchObject({ id: 'FluidCode', count: 3, added: 3, modified: 0, deleted: 0, rejected: [] });
    expect(getPlantData(result.document).selectLists?.['FluidCode']?.title).toBe('Fluid codes');
    expect(result.affected).toEqual(['FluidCode']);
    expect(plantDataErrors(getPlantData(result.document))).toEqual([]);
  });

  it('reads a CSV with Code, Label, Flag columns', () => {
    const result = ok(hierarchyDocument(), 'import_select_list', {
      id: 'Purpose',
      csv: 'Code,Description\nPP,Personnel protection\nHC,Heat conservation\n',
    });
    expect(result.data).toMatchObject({ count: 2, entries: [{ code: 'PP', label: 'Personnel protection' }, { code: 'HC' }] });
    expectRefusal(hierarchyDocument(), 'import_select_list', { id: 'Purpose', csv: 'Name,X\na,b\n' }, 'DAT_IMPORT_KEY_MISSING');
  });

  it('validates a property assignment against the codes', () => {
    const { doc } = withPump();
    const object = Object.values(getPlantData(doc).objects).find((candidate) => candidate.className === 'ServicePump');
    expect(object?.properties['FluidCode']).toBe('CW');
    expectRefusal(
      doc,
      'set_plant_properties',
      { edits: [{ object: object?.id, property: 'FluidCode', value: 'ZZ' }] },
      'DAT_PROPERTY_TYPE',
    );
    const set = ok(doc, 'set_plant_properties', { edits: [{ object: object?.id, property: 'FluidCode', value: 'HO' }] });
    expect(set.rejected).toBeUndefined();
    const { doc: raw, id } = addEquipment(classDoc());
    expectRefusal(
      raw,
      'assign_plant_object',
      { target: id, className: 'ServicePump', hierarchy: 'U10', tagFields: { seq: 2 }, properties: { FluidCode: 'nope' } },
      'DAT_PROPERTY_TYPE',
    );
  });

  it('refuses a class whose select list is not a text property or has a pattern', () => {
    const doc = hierarchyDocument();
    expectRefusal(
      doc,
      'define_plant_class',
      { name: 'Bad', properties: [{ name: 'N', type: 'integer', selectList: 'X' }] },
      'DAT_PROPERTY_DEFINITION_INVALID',
    );
    expectRefusal(
      doc,
      'define_plant_class',
      { name: 'Bad', properties: [{ name: 'N', type: 'text', pattern: 'a', selectList: 'X' }] },
      'DAT_PROPERTY_DEFINITION_INVALID',
    );
    expectRefusal(
      doc,
      'define_plant_class',
      { name: 'Bad', properties: [{ name: 'N', type: 'text', selectList: 'x y' }] },
      'DAT_PROPERTY_DEFINITION_INVALID',
    );
  });

  it('refuses an assignment against a list that is not in the project', () => {
    const doc = apply(hierarchyDocument(), 'define_plant_class', {
      name: 'ServicePump',
      classCode: 'PP',
      tagFormat: '{classCode}-{seq}',
      properties: [{ name: 'FluidCode', type: 'text', selectList: 'Gone' }],
    });
    const { doc: withEquipment, id } = addEquipment(doc);
    const refused = expectRefusal(
      withEquipment,
      'assign_plant_object',
      { target: id, className: 'ServicePump', hierarchy: 'U10', tagFields: { seq: 1 }, properties: { FluidCode: 'P' } },
      'DAT_PROPERTY_TYPE',
    );
    expect(refused.summary).toContain('select list Gone is not in the project');
  });

  describe('bulkload flags', () => {
    const base = apply(hierarchyDocument(), 'import_select_list', { id: 'FluidCode', rows: FLUIDS });

    it('A adds, M modifies, D deletes, no flag adds or modifies', () => {
      const result = ok(base, 'import_select_list', {
        id: 'FluidCode',
        mode: 'bulkload',
        rows: [
          { code: 'ST', label: 'Steam', flag: 'A' },
          { code: 'P', label: 'Process fluid', flag: 'M' },
          { code: 'HO', flag: 'D' },
          { code: 'N2', label: 'Nitrogen' },
          { code: 'CW', label: 'Cooling' },
        ],
      });
      expect(result.data).toMatchObject({ count: 4, added: 2, modified: 2, deleted: 1 });
      const codes = (result.data as { entries: Array<{ code: string; label?: string }> }).entries;
      expect(codes.map((entry) => entry.code)).toEqual(['P', 'CW', 'ST', 'N2']);
      expect(codes[0]?.label).toBe('Process fluid');
    });

    it('rejects A on an existing code, M or D on a missing one, and applies nothing unless skip', () => {
      const rows = [
        { code: 'P', flag: 'A' },
        { code: 'XX', flag: 'M' },
        { code: 'YY', flag: 'D' },
        { code: 'OK', flag: 'A' },
      ];
      const refused = expectRefusal(base, 'import_select_list', { id: 'FluidCode', mode: 'bulkload', rows }, 'DAT_SELECT_ROW_REJECTED');
      expect(refused.error?.paths).toEqual(['rows[0]', 'rows[1]', 'rows[2]']);
      const skipped = ok(base, 'import_select_list', { id: 'FluidCode', mode: 'bulkload', rows, onRejected: 'skip' });
      expect(skipped.data).toMatchObject({ count: 4, added: 1, rejected: [{ row: 'rows[0]' }, { row: 'rows[1]' }, { row: 'rows[2]' }] });
    });

    it('takes the flags of a CSV column', () => {
      const result = ok(base, 'import_select_list', { id: 'FluidCode', mode: 'bulkload', csv: 'Code,Label,Flag\nST,Steam,A\nCW,,D\n' });
      expect((result.data as { entries: Array<{ code: string }> }).entries.map((entry) => entry.code)).toEqual(['P', 'HO', 'ST']);
    });

    it('refuses flags in replace mode and a delete of a used code', () => {
      expectRefusal(base, 'import_select_list', { id: 'FluidCode', rows: [{ code: 'P', flag: 'A' }] }, 'DAT_SELECT_LIST_INVALID', 'mode');
      const { doc } = withPump();
      expectRefusal(doc, 'import_select_list', { id: 'FluidCode', rows: [{ code: 'P' }] }, 'DAT_SELECT_IN_USE');
      const flagged = expectRefusal(
        doc,
        'import_select_list',
        { id: 'FluidCode', mode: 'bulkload', rows: [{ code: 'CW', flag: 'D' }] },
        'DAT_SELECT_ROW_REJECTED',
      );
      expect(flagged.summary).toContain('in use');
      const kept = ok(doc, 'import_select_list', { id: 'FluidCode', rows: [{ code: 'CW', label: 'Cooling' }, { code: 'P' }] });
      expect(kept.rejected).toBeUndefined();
    });
  });

  it('refuses bad input and is pure', () => {
    const doc = hierarchyDocument();
    const before = JSON.stringify(doc);
    execute(doc, 'import_select_list', { id: 'F', rows: FLUIDS });
    expect(JSON.stringify(doc)).toBe(before);
    expectRefusal(doc, 'import_select_list', { id: '1bad', rows: FLUIDS }, 'DAT_SELECT_LIST_INVALID', 'id');
    expectRefusal(doc, 'import_select_list', { id: 'F' }, 'DAT_SELECT_LIST_INVALID');
    expectRefusal(doc, 'import_select_list', { id: 'F', rows: FLUIDS, csv: 'Code\nA\n' }, 'DAT_SELECT_LIST_INVALID');
    expectRefusal(doc, 'import_select_list', { id: 'F', rows: [{ code: '  ' }] }, 'DAT_SELECT_LIST_INVALID');
    expectRefusal(doc, 'import_select_list', { id: 'F', rows: [{ code: 'A' }, { code: 'A' }] }, 'DAT_SELECT_ROW_REJECTED');
    expectRefusal(doc, 'import_select_list', { id: 'F', fileBase64: '!!!' }, 'DAT_IMPORT_FORMAT');
    expect(dataOf<{ count: number }>(doc, 'import_select_list', { id: 'F', rows: [] }).count).toBe(0);
  });

  it('is checked at load: a bad list or a value outside it is a file error', () => {
    const { doc } = withPump();
    const raw = JSON.parse(JSON.stringify(getPlantData(doc))) as Record<string, unknown>;
    expect(plantDataErrors(raw)).toEqual([]);
    expect(plantDataErrors({ ...raw, selectLists: { FluidCode: { id: 'Other', entries: [] } } }).join('|')).toContain(
      'id must equal its key',
    );
    expect(
      plantDataErrors({ ...raw, selectLists: { FluidCode: { id: 'FluidCode', entries: [{ code: 'A' }, { code: 'A' }] } } }).join('|'),
    ).toContain('listed twice');
    expect(plantDataErrors({ ...raw, selectLists: { FluidCode: { id: 'FluidCode', entries: [{ code: 'P' }] } } }).join('|')).toContain(
      'not a code of select list',
    );
    expect(plantDataErrors({ ...raw, selectLists: 5 }).length).toBeGreaterThan(0);
  });

  it('a subclass cannot drop or change the select list of an inherited property', () => {
    const doc = classDoc();
    expectRefusal(
      doc,
      'define_plant_class',
      { name: 'SubPump', parent: 'ServicePump', properties: [{ name: 'FluidCode', type: 'text' }] },
      'DAT_PROPERTY_DEFINITION_INVALID',
    );
    const sub = ok(doc, 'define_plant_class', {
      name: 'SubPump2',
      parent: 'ServicePump',
      properties: [{ name: 'FluidCode', type: 'text', selectList: 'FluidCode', required: true }],
    });
    expect(sub.rejected).toBeUndefined();
  });
});
