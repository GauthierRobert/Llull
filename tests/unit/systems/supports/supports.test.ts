/** Gap 12 S3P-M5: support closed forms (VC-S3P-10..13), catalogue / template commands, place_supports (fixed, by rule, explicit points, refusals), re-derivation. */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { getSupports } from '@aec/systems/supports/model';
import { GRAVITY, massPerM, trunnionMomentNm } from '@aec/systems/supports/loads';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { expectNoOp, expectPure } from '../../../helpers/expectNoOp';
import { HANGERS, placed, supportScene } from './fixtures';

const VC = (
  JSON.parse(
    readFileSync(path.resolve(__dirname, '../../../../docs/plant/12-smart3d-parity/validation/data/expected_closed_forms.json'), 'utf8'),
  ) as { supports: Record<string, Record<string, number>> }
).supports;

const CATALOG = {
  id: 'cat',
  components: [
    { type: 'pipe_clamp', dn: [100], heightMm: 40, ratedLoadN: 6000, source: 'maker' },
    { type: 'rod', diameter: 'M10', ratedLoadN: 3300, source: 'maker' },
    { type: 'beam_clamp', heightMm: 50, ratedLoadN: 5000, source: 'maker' },
  ],
};

describe('closed forms (VC-S3P-10, 12, 13)', () => {
  it('DN100 STD steel and water per metre, and the 4 m tributary load', () => {
    const mass = massPerM(114.3, 6.02, 'water', 0, 0);
    expect(mass.steelKgPerM).toBeCloseTo(VC['VC-S3P-10']?.['pipeSteelKgPerM'] as number, 4);
    expect(mass.contentsKgPerM).toBeCloseTo(VC['VC-S3P-10']?.['waterKgPerM'] as number, 4);
    expect((mass.steelKgPerM + mass.contentsKgPerM) * 4 * GRAVITY).toBeCloseTo(VC['VC-S3P-10']?.['supportLoadN'] as number, 2);
    expect(massPerM(114.3, 6.02, { densityKgM3: 500 }, 50, 100).insulationKgPerM).toBeCloseTo(
      (Math.PI / 4) * (0.2143 * 0.2143 - 0.1143 * 0.1143) * 100,
      9,
    );
    expect(massPerM(114.3, 6.02, 'empty', 0, 0).contentsKgPerM).toBe(0);
  });

  it('trunnion moment and utilisation', () => {
    expect(trunnionMomentNm(VC['VC-S3P-12']?.['trunnionForceN'] as number, VC['VC-S3P-12']?.['leverMm'] as number)).toBe(
      VC['VC-S3P-12']?.['bendingMomentNm'],
    );
    expect((VC['VC-S3P-13']?.['loadN'] as number) / (VC['VC-S3P-13']?.['rodCapacityN'] as number)).toBeCloseTo(
      VC['VC-S3P-13']?.['utilisation'] as number,
      4,
    );
  });
});

describe('import_support_catalog / define_support_assembly', () => {
  it('stores catalogues and templates, refuses malformed ones and unknown component types', () => {
    let doc = apply(createEmptyDocument(), 'import_support_catalog', { catalog: CATALOG });
    expectNoOp(execute(doc, 'import_support_catalog', { catalog: CATALOG }), doc, 'already stored');
    expectRefusal(
      doc,
      'import_support_catalog',
      { catalog: { ...CATALOG, components: [{ type: 'rod', ratedLoadN: 1 }] } },
      'HSP_CATALOG_INVALID',
    );
    expect(
      ok(doc, 'import_support_catalog', { catalog: { ...CATALOG, components: [{ type: 'rod', ratedLoadN: 1 }] }, replace: true }).summary,
    ).toContain('unverified');
    expectRefusal(doc, 'import_support_catalog', { catalog: { id: 'x', components: [] } }, 'HSP_CATALOG_INVALID');
    const slots = [
      { role: 'pipe', componentType: 'pipe_clamp' },
      { role: 'connector', componentType: 'rod' },
      { role: 'structure', componentType: 'beam_clamp' },
    ];
    doc = apply(doc, 'define_support_assembly', { id: 'RH', slots, restraint: 'hanger', rule: { dnMin: 50, dnMax: 150 } });
    expect(getSupports(doc).assemblies['RH']).toMatchObject({ restraint: 'hanger', rule: { dnMin: 50, dnMax: 150 } });
    expectNoOp(
      execute(doc, 'define_support_assembly', { id: 'RH', slots, restraint: 'hanger', rule: { dnMin: 50, dnMax: 150 } }),
      doc,
      'already defined',
    );
    expectRefusal(doc, 'define_support_assembly', { id: 'RH', slots, restraint: 'rest' }, 'HSP_ASSEMBLY_INVALID');
    expectRefusal(doc, 'define_support_assembly', { id: 'bad id', slots, restraint: 'rest' }, 'HSP_ASSEMBLY_INVALID');
    expectRefusal(doc, 'define_support_assembly', { id: 'X', slots: slots.slice(1), restraint: 'rest' }, 'HSP_ASSEMBLY_INVALID');
    expectRefusal(
      doc,
      'define_support_assembly',
      { id: 'X', slots: [...slots, { role: 'connector', componentType: 'spring' }], restraint: 'rest' },
      'HSP_ASSEMBLY_INVALID',
    );
    expectRefusal(doc, 'define_support_assembly', { id: 'X', slots, restraint: 'rest', rule: { dnMin: -1 } }, 'HSP_ASSEMBLY_INVALID');
    expect(
      getSupports(apply(doc, 'define_support_assembly', { id: 'RH', slots, restraint: 'guide', replace: true })).assemblies['RH']
        ?.restraint,
    ).toBe('guide');
  });

  it('is pure', () => {
    const doc = createEmptyDocument();
    expectPure(doc, () => execute(doc, 'import_support_catalog', { catalog: CATALOG }));
  });
});

describe('place_supports', () => {
  it('hangs three rod hangers under the beams, skips points without steel', () => {
    const result = ok(supportScene(), 'place_supports', HANGERS);
    const rows = (result.data as { supports: Array<Record<string, unknown>>; skipped: Array<{ code: string }> }).supports;
    expect(rows.map((row) => row['mark'])).toEqual(['HS-0001', 'HS-0002', 'HS-0003']);
    expect(rows.every((row) => Math.abs((row['rodLengthMm'] as number) - (VC['VC-S3P-11']?.['rodLengthMm'] as number)) < 1e-3)).toBe(true);
    expect((result.data as { skipped: Array<{ code: string }> }).skipped.map((row) => row.code)).toEqual(['HSP_NO_STEEL', 'HSP_NO_STEEL']);
    expect(result.affected).toContain(`${String(rows[0]?.['id'])}/body`);
  });

  it('refuses a second placement on the same points and every bad request', () => {
    const doc = supportScene();
    const once = apply(doc, 'place_supports', HANGERS);
    expectRefusal(once, 'place_supports', HANGERS, 'HSP_POSITION_INVALID');
    expectRefusal({ ...doc, units: 'm' }, 'place_supports', HANGERS, 'HSP_UNITS_UNSUPPORTED');
    expectRefusal(doc, 'place_supports', { ...HANGERS, line: 'NOPE' }, 'HSP_LINE_UNKNOWN');
    expectRefusal(doc, 'place_supports', { ...HANGERS, assemblyId: 'NOPE' }, 'HSP_ASSEMBLY_UNKNOWN');
    expectRefusal(doc, 'place_supports', { line: HANGERS.line, assemblyId: 'RH-1' }, 'HSP_POSITION_INVALID');
    expectRefusal(doc, 'place_supports', { ...HANGERS, spacing: 0 }, 'HSP_POSITION_INVALID');
    expectRefusal(
      doc,
      'place_supports',
      { line: HANGERS.line, assemblyId: 'RH-1', at: [{ leg: 0, distance: 1000 }] },
      'HSP_POSITION_INVALID',
    );
    expectRefusal(
      doc,
      'place_supports',
      { line: HANGERS.line, assemblyId: 'RH-1', at: [{ leg: 9, distance: 1000 }] },
      'HSP_POSITION_INVALID',
    );
    expectRefusal(
      doc,
      'place_supports',
      { line: HANGERS.line, assemblyId: 'RH-1', at: [{ runId: 'NOPE', leg: 1, distance: 1000 }] },
      'HSP_POSITION_INVALID',
    );
    expectRefusal(supportScene(7), 'place_supports', { line: HANGERS.line, assemblyId: 'byRule', spacing: 4000 }, 'HSP_NO_RULE_MATCH');
    expectRefusal(doc, 'place_supports', { ...HANGERS, memberId: 'NOPE' }, 'HSP_NO_STEEL');
  });

  it('places at explicit points and on a named member', () => {
    const doc = supportScene();
    const rows = data<{ supports: Array<{ alongMm: number; memberId: string }> }>(doc, 'place_supports', {
      line: 'run-8.1',
      assemblyId: 'RH-1',
      at: [{ leg: 1, distance: 4800 }],
      memberId: 'SB2',
    }).supports;
    expect(rows).toEqual([expect.objectContaining({ alongMm: 8000, memberId: 'member-2' })]);
  });

  it('selects by rule: the first template whose rule and sizes fit, a rest on steel below', () => {
    const doc = supportScene(12, (actions) => {
      actions.push(
        { command: 'add_steel_member', params: { start: [-1500, 2800, 3500], end: [1500, 2800, 3500], profile: 'IPE300' } },
        {
          command: 'import_support_catalog',
          params: { catalog: { id: 'rest', components: [{ type: 'shoe', dn: [100], heightMm: 100, ratedLoadN: 8000 }] } },
        },
        {
          command: 'define_support_assembly',
          params: {
            id: 'SMALL',
            slots: [
              { role: 'pipe', componentType: 'pipe_clamp' },
              { role: 'structure', componentType: 'beam_clamp' },
            ],
            restraint: 'hanger',
            rule: { dnMax: 50 },
          },
        },
        {
          command: 'define_support_assembly',
          params: {
            id: 'SHOE',
            slots: [
              { role: 'pipe', componentType: 'shoe' },
              { role: 'structure', componentType: 'shoe' },
            ],
            restraint: 'rest',
            rule: { dnMin: 80, temperatureMaxC: 100, maxDistanceToSteelMm: 500 },
          },
        },
      );
    });
    const rows = data<{ supports: Array<{ assemblyId: string; legLengthMm: number; memberId: string }> }>(doc, 'place_supports', {
      line: HANGERS.line,
      assemblyId: 'byRule',
      at: [{ leg: 1, distance: 2800 }],
    }).supports;
    expect(rows).toEqual([expect.objectContaining({ assemblyId: 'SHOE', memberId: 'member-4' })]);
    expect(rows[0]?.legLengthMm).toBeCloseTo(4200 - 57.15 - 100 - (3650 + 100), 6);
    expectRefusal(
      doc,
      'place_supports',
      { line: HANGERS.line, assemblyId: 'byRule', at: [{ leg: 1, distance: 6000 }] },
      'HSP_NO_RULE_MATCH',
    );
  });

  it('refuses a size the catalogue does not carry', () => {
    const doc = supportScene(12, (actions) => {
      const catalog = actions[11]?.params?.['catalog'] as { components: Array<{ dn?: number[] }> };
      (catalog.components[0] as { dn?: number[] }).dn = [50];
    });
    expectRefusal(doc, 'place_supports', HANGERS, 'HSP_NO_COMPONENT_FOR_SIZE');
  });

  it('re-derives a support when its steel moves or goes', () => {
    const doc = apply(supportScene(), 'place_supports', HANGERS);
    const first = placed(doc)[0]?.id as string;
    const moved = execute(doc, 'move_building_element', { elementIds: ['member-1'], delta: [0, 3000] });
    expect(moved.document.entities[`${first}/body`]).toBeUndefined();
    const check = data<{ counts: { byCode: Record<string, number> } }>(moved.document, 'check_supports', {});
    expect(check.counts.byCode['HSP_NO_STEEL']).toBe(1);
    const deleted = apply(doc, 'delete_building_element', { elementIds: ['member-2'] });
    expect(data<{ counts: { byCode: Record<string, number> } }>(deleted, 'check_supports', {}).counts.byCode['HSP_NO_STEEL']).toBe(1);
  });

  it('is pure', () => {
    const doc = supportScene();
    expectPure(doc, () => execute(doc, 'place_supports', HANGERS));
  });
});
