/** PHY-11 VC-CRP-66 (FR-CRP-20): export_material_cards writes no *CREEP card of a private-library law (CRP_LAW_PRIVATE), like fea_export. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { privateLabel, privateLibraryOf } from '@core/model/privateLibrary';
import type { MaterialLibraryEntry } from '@core/model/materialLibrary';
import type { CadDocument } from '@core/model/types';
import { creepCube } from './support';

const REF = { libraryId: 'nims-fit', version: '3', sha256: 'a'.repeat(64) };
const ENTRY: MaterialLibraryEntry = {
  ...REF,
  title: 'Company creep fits',
  storage: 'private',
  licence: 'licensed-no-redistribution',
  exportMarking: { regime: 'none' },
};

function withRecord(entry: MaterialLibraryEntry | null, pinned = true): CadDocument {
  const { doc } = creepCube();
  const material = doc.materials['norton'];
  if (material === undefined) throw new Error('fixture material missing');
  return {
    ...doc,
    materials: {
      ...doc.materials,
      norton: {
        ...material,
        record: {
          id: 'norton',
          designation: 'Norton steel',
          specs: [],
          licence: 'licensed-no-redistribution',
          exportMarking: { regime: 'none' },
          ...(pinned ? { libraryRef: REF } : {}),
        },
      },
    },
    ...(entry !== null ? { materialLibraries: { [entry.libraryId]: entry } } : {}),
  };
}

describe('export_material_cards private-library creep law (VC-CRP-66)', () => {
  it('a public law still writes the *CREEP card', () => {
    const result = execute(creepCube().doc, 'export_material_cards', { material: 'norton', target: 'calculix' });
    expect(result.rejected).toBeUndefined();
    expect((result.data as { lines: string[] }).lines.join('\n')).toContain('*CREEP');
  });

  it.each([
    ['a declared private library', ENTRY, true, "library 'nims-fit'"],
    ['an undeclared library pin (fail-closed)', null, true, "library 'nims-fit'"],
    ['an unpinned licensed record', null, false, "record 'norton'"],
  ])('%s: refused with CRP_LAW_PRIVATE, no card, no coefficients; is pure', (_name, entry, pinned, label) => {
    const doc = withRecord(entry, pinned);
    const before = structuredClone(doc);
    const result = execute(doc, 'export_material_cards', { material: 'norton', target: 'calculix' });
    expect(result.rejected).toBe(true);
    expect(result.error?.code).toBe('CRP_LAW_PRIVATE');
    expect(result.summary).toContain('CRP_LAW_PRIVATE');
    expect(result.summary).toContain(label);
    expect(result.data).toMatchObject({ code: 'CRP_LAW_PRIVATE', path: 'set.creep' });
    expect(JSON.stringify(result.data)).not.toContain('*CREEP');
    expect(result.document).toBe(doc);
    expect(doc).toEqual(before);
  });

  it('a private material with a set without the creep member is written, no *CREEP', () => {
    const { doc } = creepCube({ creep: false, step: null });
    const material = doc.materials['norton'];
    if (material === undefined) throw new Error('fixture material missing');
    const record = withRecord(ENTRY).materials['norton']?.record;
    const priv: CadDocument = {
      ...doc,
      materials: { norton: { ...material, ...(record !== undefined ? { record } : {}) } },
      materialLibraries: { [ENTRY.libraryId]: ENTRY },
    };
    const result = execute(priv, 'export_material_cards', { material: 'norton', target: 'calculix' });
    expect(result.rejected).toBeUndefined();
    expect((result.data as { lines: string[] }).lines.join('\n')).not.toContain('*CREEP');
  });

  it('an export-controlled private material without confirmation: the export-control code wins', () => {
    const doc = withRecord(ENTRY);
    const material = doc.materials['norton'];
    const record = material?.record;
    if (material === undefined || record === undefined) throw new Error('fixture material missing');
    const controlled: CadDocument = {
      ...doc,
      materials: { norton: { ...material, record: { ...record, exportMarking: { regime: 'ITAR' } } } },
    };
    const result = execute(controlled, 'export_material_cards', { material: 'norton', target: 'calculix' });
    expect(result.rejected).toBe(true);
    expect(result.error?.code).toBe('MAT_EXPORT_CONTROLLED');
  });

  it('the nastran target is refused too', () => {
    const result = execute(withRecord(ENTRY), 'export_material_cards', { material: 'norton', target: 'nastran' });
    expect(result.error?.code).toBe('CRP_LAW_PRIVATE');
  });

  it('privateLibraryOf (core rule): null for no record or an embedded open library', () => {
    expect(privateLibraryOf(creepCube().doc, 'norton')).toBeNull();
    expect(privateLibraryOf(creepCube().doc, 'missing')).toBeNull();
    const doc = withRecord({ ...ENTRY, storage: 'embedded', licence: 'open-data' });
    const open: CadDocument = {
      ...doc,
      materials: { norton: { ...doc.materials['norton']!, record: { ...doc.materials['norton']!.record!, licence: 'open-data' } } },
    };
    expect(privateLibraryOf(open, 'norton')).toBeNull();
    const library = privateLibraryOf(withRecord(ENTRY), 'norton');
    expect(library && privateLabel(library)).toBe("library 'nims-fit'");
  });
});
