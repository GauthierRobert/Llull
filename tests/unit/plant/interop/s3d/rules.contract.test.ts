/** Plant 11 S3D: the rule list of the code equals the rule catalogue as data (TECHNICAL_SPEC §6, validation/data/s3d_rules.json). */

import { describe, expect, it } from 'vitest';
import { ALL_S3D_RULES } from '@aec/plant/interop/s3d/rules/catalog';
import type { S3dRoute } from '@aec/plant/interop/s3d/rules/types';
import { createEmptyDocument } from '@core/model/types';
import { apply, expectRefusal } from '../../../../helpers/commandAssertions';
import { packJson } from './s3dFixtures';

interface JsonRule {
  id: string;
  routes: string;
  layer: string;
  severity: string;
  unforceable: boolean;
  grade: string;
  code: string;
}

const LETTERS: Record<string, S3dRoute> = { R: 'reference', S: 'steel', P: 'piping', E: 'equipment', D: 'equipment', I: 'pid' };
const ALL: S3dRoute[] = ['reference', 'steel', 'piping', 'equipment', 'pid'];
const catalogue = packJson<{ count: number; rules: JsonRule[] }>('data/s3d_rules.json');
const routesOf = (value: string): S3dRoute[] =>
  (value === 'all' ? ALL : [...new Set(value.split(' ').map((letter) => LETTERS[letter] as S3dRoute))]).sort();

describe('S3D rule catalogue contract', () => {
  it('lists 90 rules in the data file', () => {
    expect(catalogue.rules).toHaveLength(90);
    expect(catalogue.count).toBe(90);
  });

  it('every implemented rule equals its JSON row, and ids are unique', () => {
    const ids = ALL_S3D_RULES.map((rule) => rule.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const rule of ALL_S3D_RULES) {
      const row = catalogue.rules.find((candidate) => candidate.id === rule.id);
      expect(row, `${rule.id} is not in s3d_rules.json`).toBeDefined();
      if (row === undefined) continue;
      expect({
        id: rule.id,
        code: rule.code,
        layer: rule.layer,
        severity: rule.severity,
        grade: rule.grade,
        unforceable: rule.unforceable,
        routes: [...rule.routes].sort(),
      }).toEqual({
        id: row.id,
        code: row.code,
        layer: row.layer === '—' ? 'meta' : row.layer,
        severity: row.severity,
        grade: row.grade,
        unforceable: row.unforceable,
        routes: routesOf(row.routes),
      });
    }
  });

  it('all 90 JSON rule ids are implemented', () => {
    expect(ALL_S3D_RULES.map((rule) => rule.id).sort()).toEqual(catalogue.rules.map((row) => row.id).sort());
  });

  it('no L0 / L4 rule is overridable, and set_s3d_profile refuses lowering S3D-PIP-09', () => {
    for (const rule of ALL_S3D_RULES.filter((candidate) => candidate.layer === 'L0' || candidate.layer === 'L4'))
      expect(rule.overridable, rule.id).toBe(false);
    const rule = ALL_S3D_RULES.find((candidate) => candidate.id === 'S3D-PIP-09');
    expect(rule?.layer).toMatch(/^L[04]$/);
    const doc = apply(createEmptyDocument(), 'set_s3d_profile', {});
    expectRefusal(
      doc,
      'set_s3d_profile',
      { profile: { severity: { 'S3D-PIP-09': 'info' } } },
      'S3D_PROFILE_INVALID',
      'profile.severity.S3D-PIP-09',
    );
  });
});
