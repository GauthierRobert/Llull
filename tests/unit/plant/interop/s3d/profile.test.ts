/** Plant 11 S3D M1: `set_s3d_profile` (VC-S3D-01, VC-S3D-19; FR-S3D-01, 02, 17, 25) and the document extension of `doc.plant.s3d`. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { createEmptyDocument } from '@core/model/types';
import { DEFAULT_S3D_PROFILE, type S3dProfile } from '@aec/plant/interop/s3d/model';
import { apply, data, expectRefusal, ok } from '../../../../helpers/commandAssertions';
import { s3dSliceErrors } from '@aec/plant/interop/s3d/validate';
import { profileDocument } from './s3dFixtures';

interface Answer {
  profile: S3dProfile;
  changed: string[];
  hash: string;
}

describe('set_s3d_profile', () => {
  it('VC-S3D-01: {} on an empty document creates the default profile with its named defaults', () => {
    const doc = createEmptyDocument();
    const result = ok(doc, 'set_s3d_profile', {});
    const answer = result.data as Answer;
    expect(answer.profile).toEqual(DEFAULT_S3D_PROFILE);
    expect(answer.profile.ifc.schema).toBe('IFC4');
    expect(answer.profile.units).toEqual({ length: 'mm', npdSystem: 'in' });
    expect(answer.profile.coordinateLimitM).toBe(100000);
    expect(answer.profile.naming.maxNameLength).toBe(30);
    expect(answer.profile.equipment.bulkloadMode).toBe('append');
    expect(answer.hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(answer.changed).toContain('ifc.schema');
    expect(result.document.plant?.s3d?.profile).toEqual(DEFAULT_S3D_PROFILE);
    expect(result.document.featureHistory).toHaveLength(1);
    expect(result.summary).toContain('profile created');
  });

  it('VC-S3D-01: IFC4X3_ADD2 is refused with S3D_PROFILE_SCHEMA and the path, document unchanged', () => {
    const doc = profileDocument();
    const result = expectRefusal(
      doc,
      'set_s3d_profile',
      { profile: { ifc: { schema: 'IFC4X3_ADD2' } } },
      'S3D_PROFILE_SCHEMA',
      'profile.ifc.schema',
    );
    expect(result.error?.paths).toEqual(['profile.ifc.schema']);
    expect(createEmptyDocument().plant?.s3d).toBeUndefined();
  });

  it('VC-S3D-19: delete_replace is refused with S3D_BULKLOAD_MODE', () => {
    expectRefusal(
      createEmptyDocument(),
      'set_s3d_profile',
      { profile: { equipment: { catalogMode: 'catalog_pack', bulkloadMode: 'delete_replace' } } },
      'S3D_BULKLOAD_MODE',
      'profile.equipment.bulkloadMode',
    );
  });

  it('merges field by field onto the current profile and reports the changed paths and a new hash', () => {
    const doc = profileDocument();
    const first = data<Answer>(doc, 'set_s3d_profile', {});
    const result = ok(doc, 'set_s3d_profile', { profile: { origin: { offsetM: [512000, 5600000, 100] }, naming: { maxNameLength: 24 } } });
    const answer = result.data as Answer;
    expect(answer.changed).toEqual(['naming.maxNameLength', 'origin.offsetM']);
    expect(answer.profile.origin).toEqual({ offsetM: [512000, 5600000, 100], rotationDeg: 0, mode: 'site_placement' });
    expect(answer.profile.units).toEqual(DEFAULT_S3D_PROFILE.units);
    expect(answer.hash).not.toBe(first.hash);
    expect(result.document.featureHistory.length).toBe(doc.featureHistory.length + 1);
  });

  it('reset starts from the defaults; a repeated call changes nothing and adds no step', () => {
    const custom = apply(profileDocument(), 'set_s3d_profile', { profile: { units: { length: 'm' } } });
    const reset = ok(custom, 'set_s3d_profile', { reset: true, profile: { naming: { maxNameLength: 20 } } });
    expect((reset.data as Answer).profile.units.length).toBe('mm');
    expect((reset.data as Answer).profile.naming.maxNameLength).toBe(20);
    const again = ok(reset.document, 'set_s3d_profile', { profile: { naming: { maxNameLength: 20 } } });
    expect(again.document).toBe(reset.document);
    expect((again.data as Answer).changed).toEqual([]);
    expect(again.summary).toContain('unchanged');
  });

  it('refuses invalid values with S3D_PROFILE_INVALID and every path', () => {
    const doc = profileDocument();
    const result = expectRefusal(
      doc,
      'set_s3d_profile',
      { profile: { coordinateLimitM: 0, steel: { cardinalPoints: [0, 11] }, severity: { 'not-a-rule': 'error' } } },
      'S3D_PROFILE_INVALID',
    );
    expect(result.error?.paths).toEqual(['profile.coordinateLimitM', 'profile.steel.cardinalPoints', 'profile.severity.not-a-rule']);
  });

  it('raises any rule severity and lowers only an overridable one', () => {
    const doc = profileDocument();
    const raised = apply(doc, 'set_s3d_profile', { profile: { severity: { 'S3D-STL-03': 'error', 'S3D-GEN-03': 'info' } } });
    expect(raised.plant?.s3d?.profile.severity).toEqual({ 'S3D-GEN-03': 'info', 'S3D-STL-03': 'error' });
    expectRefusal(
      doc,
      'set_s3d_profile',
      { profile: { severity: { 'S3D-GEN-01': 'info' } } },
      'S3D_PROFILE_INVALID',
      'profile.severity.S3D-GEN-01',
    );
    expectRefusal(
      doc,
      'set_s3d_profile',
      { profile: { severity: { 'S3D-GEN-12': 'warning' } } },
      'S3D_PROFILE_INVALID',
      'profile.severity.S3D-GEN-12',
    );
  });

  it('is pure: the document passed in is not modified', () => {
    const doc = profileDocument();
    const before = JSON.stringify(doc);
    execute(doc, 'set_s3d_profile', { profile: { units: { length: 'm' } } });
    execute(doc, 'set_s3d_profile', { profile: { ifc: { schema: 'IFC4X3_ADD2' } } });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('rejects an unknown field and a bad enum value at the schema, document unchanged', () => {
    const doc = profileDocument();
    for (const profile of [{ ifc: { scheme: 'IFC4' } }, { units: { length: 'km' } }]) {
      const result = execute(doc, 'set_s3d_profile', { profile });
      expect(result.rejected).toBe(true);
      expect(result.document).toBe(doc);
    }
  });
});

describe('the S3D document extension', () => {
  it('round-trips through save and load', () => {
    const doc = apply(profileDocument(), 'set_s3d_profile', { profile: { units: { length: 'm' }, origin: { rotationDeg: 15 } } });
    const loaded = deserializeDocument(serializeDocument(doc));
    expect(loaded.plant?.s3d).toEqual(doc.plant?.s3d);
  });

  it('restore fills a profile field a file lacks with its default', () => {
    const doc = profileDocument();
    const raw = JSON.parse(serializeDocument(doc)) as { document: { plant: { s3d: { profile: Record<string, unknown> } } } };
    delete raw.document.plant.s3d.profile['naming'];
    const loaded = deserializeDocument(JSON.stringify(raw));
    expect(loaded.plant?.s3d?.profile.naming).toEqual(DEFAULT_S3D_PROFILE.naming);
  });

  it('refuses a file with an invalid profile or a table with a repeated key', () => {
    const raw = JSON.parse(serializeDocument(profileDocument())) as { document: { plant: { s3d: Record<string, unknown> } } };
    const badProfile = structuredClone(raw);
    (badProfile.document.plant.s3d['profile'] as Record<string, unknown>)['coordinateLimitM'] = -1;
    expect(() => deserializeDocument(JSON.stringify(badProfile))).toThrow(/coordinateLimitM/);
    const badTable = structuredClone(raw);
    badTable.document.plant.s3d['tables'] = {
      section: {
        kind: 'section',
        rows: [
          { llullSection: 'A', s3dSection: 'A' },
          { llullSection: 'A', s3dSection: 'B' },
        ],
        source: { name: 'x', sha256: 'y', format: 'csv' },
        unverified: false,
      },
    };
    expect(() => deserializeDocument(JSON.stringify(badTable))).toThrow(/repeats the key/);
  });

  it('names every structural problem of a malformed slice', () => {
    const errors = (slice: unknown): string[] => s3dSliceErrors(slice);
    expect(errors(undefined)).toEqual([]);
    expect(errors('x')).toEqual(['plant.s3d must be an object']);
    const good = { schema: 'llull-s3d/1', profile: DEFAULT_S3D_PROFILE, tables: {} };
    expect(errors({ ...good, schema: 'x' })).toEqual(['plant.s3d.schema must be llull-s3d/1']);
    expect(errors({ ...good, profile: 3 })).toEqual(['plant.s3d.profile: must be an object']);
    expect(errors({ ...good, tables: 3 })).toEqual(['plant.s3d.tables must be an object']);
    const source = { name: 'n', sha256: 's', format: 'csv' };
    const table = (over: Record<string, unknown>): string[] =>
      errors({ ...good, tables: { section: { kind: 'section', rows: [], source, unverified: false, ...over } } });
    expect(errors({ ...good, tables: { nope: {} } })[0]).toContain('unknown table');
    expect(table({ rows: 3 })[0]).toContain('rows must be a list');
    expect(table({ kind: 'spec' })[0]).toContain('kind must be section');
    expect(table({ source: 1 })[0]).toContain('source must be');
    expect(table({ unverified: 'no' })[0]).toContain('unverified must be a boolean');
    expect(table({ rows: [3, { llullSection: 'A' }] })).toEqual([
      'plant.s3d.tables.section.rows[0] must map columns to text, numbers or booleans',
      'plant.s3d.tables.section.rows[1] misses column(s) s3dSection',
    ]);
    expect(table({ rows: [{ llullSection: 'A', s3dSection: 'A' }] })).toEqual([]);
    expect(errors({ ...good, profile: { ...DEFAULT_S3D_PROFILE, severity: 'x' } })[0]).toContain('severity');
    expect(errors({ ...good, profile: { ...DEFAULT_S3D_PROFILE, severity: { 'S3D-GEN-01': 'loud' } } })[0]).toContain(
      'must be error, warning or info',
    );
  });
});
