/** S3P-SPC-03: dust zones 20 / 21 / 22 (IEC 60079-10-2), equipment protection levels, types of protection and the rating check of check_hazardous_areas. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { CadDocument } from '@core/model/types';
import { getSpaces } from '@aec/systems/spaces/model';
import { bestReach, eplName, requiredRank } from '@aec/systems/spaces/protection';
import { hazardOf } from '@aec/systems/spaces/hazard';
import { ratingShortfalls } from '@aec/systems/spaces/findings';
import { spacesErrors } from '@aec/systems/spaces/validate';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { box, equipmentScene } from './fixtures';

interface Finding {
  code: string;
  severity: string;
  message: string;
  objectIds: string[];
}
const findings = (doc: CadDocument): Finding[] => data<{ findings: Finding[] }>(doc, 'check_hazardous_areas', {}).findings;

const dustZone = (zone: 20 | 21 | 22, dustGroup = 'IIIB', maxSurfaceTempC = 135): Record<string, unknown> => ({
  name: `DZ${zone}`,
  kind: 'hazardous',
  box: box([0, 0, 0], [3000, 4000, 3000]),
  hazard: { zone, dustGroup, maxSurfaceTempC },
});
const withDust = (zone: 20 | 21 | 22, rating: Record<string, unknown> | null, dustGroup = 'IIIB', temp = 135): CadDocument => {
  const doc = apply(equipmentScene(), 'define_space', dustZone(zone, dustGroup, temp));
  return rating === null ? doc : apply(doc, 'set_ex_rating', { objectIds: ['P-201'], ...rating });
};

describe('define_space: dust zones', () => {
  it('stores a dust hazard (zone, dust group, surface temperature limit) and reports it', () => {
    const doc = apply(equipmentScene(), 'define_space', dustZone(21, 'IIIC', 120));
    const space = Object.values(getSpaces(doc).spaces)[0]!;
    expect(space.hazard).toEqual({ zone: 21, dustGroup: 'IIIC', maxSurfaceTempC: 120 });
    expect(spacesErrors(doc.systems?.spaces)).toEqual([]);
    expect(deserializeDocument(serializeDocument(doc)).systems?.spaces).toEqual(doc.systems?.spaces);
  });

  it('refuses mixed or missing fields, a bad temperature, and a hazard on the wrong kind', () => {
    const doc = equipmentScene();
    const hazard = (value: Record<string, unknown>, kind = 'hazardous'): Record<string, unknown> => ({
      ...dustZone(20),
      kind,
      hazard: value,
    });
    expectRefusal(doc, 'define_space', hazard({ zone: 20, dustGroup: 'IIIA' }), 'SPC_HAZARD_MISSING', 'hazard');
    expectRefusal(doc, 'define_space', hazard({ zone: 20, maxSurfaceTempC: 100 }), 'SPC_HAZARD_MISSING', 'hazard');
    expectRefusal(
      doc,
      'define_space',
      hazard({ zone: 20, dustGroup: 'IIIA', maxSurfaceTempC: 100, gasGroup: 'IIA' }),
      'SPC_HAZARD_MISSING',
    );
    expectRefusal(doc, 'define_space', hazard({ zone: 1, gasGroup: 'IIA', tClass: 'T1', dustGroup: 'IIIA' }), 'SPC_HAZARD_MISSING');
    expectRefusal(doc, 'define_space', hazard({ zone: 1, gasGroup: 'IIA' }), 'SPC_HAZARD_MISSING');
    expectRefusal(doc, 'define_space', hazard({ zone: 22, dustGroup: 'IIIA', maxSurfaceTempC: 0 }), 'SPC_HAZARD_MISSING');
    expectRefusal(doc, 'define_space', hazard({ zone: 22, dustGroup: 'IIIA', maxSurfaceTempC: 5000 }), 'SPC_HAZARD_MISSING');
    expectRefusal(doc, 'define_space', hazard({ zone: 22, dustGroup: 'IIIA', maxSurfaceTempC: 100 }, 'area'), 'SPC_HAZARD_MISSING');
    expect(hazardOf({ zone: 21 as never, dustGroup: 'IIIA', maxSurfaceTempC: 90 })).toEqual({
      zone: 21,
      dustGroup: 'IIIA',
      maxSurfaceTempC: 90,
    });
    expect(hazardOf({ zone: 3 as never })).toContain('unknown zone');
  });

  it('works on attached spaces, spaces along a path and spaces from a selection', () => {
    const attached = apply(equipmentScene(), 'attach_space', {
      objectId: 'P-201',
      kind: 'hazardous',
      offset: [0, 0, 0],
      size: [2000, 2000, 2000],
      hazard: { zone: 22, dustGroup: 'IIIA', maxSurfaceTempC: 200 },
    });
    expect(Object.values(getSpaces(attached).spaces)[0]?.hazard).toMatchObject({ zone: 22 });
    expectRefusal(
      equipmentScene(),
      'attach_space',
      { objectId: 'P-201', kind: 'hazardous', offset: [0, 0, 0], size: [2000, 2000, 2000], hazard: { zone: 22, dustGroup: 'IIIA' } },
      'SPC_HAZARD_MISSING',
    );
    const path = apply(equipmentScene(), 'define_space_along_path', {
      name: 'DP',
      kind: 'hazardous',
      polyline: [
        [0, 0],
        [4000, 0],
      ],
      width: 1000,
      zMin: 0,
      zMax: 2000,
      hazard: { zone: 20, dustGroup: 'IIIC', maxSurfaceTempC: 80 },
    });
    expect(Object.values(getSpaces(path).spaces)[0]?.hazard).toMatchObject({ zone: 20, dustGroup: 'IIIC' });
    expectRefusal(
      equipmentScene(),
      'define_space_from_selection',
      { name: 'S', kind: 'hazardous', objectIds: ['P-201'], hazard: { zone: 21, dustGroup: 'IIIC' } },
      'SPC_HAZARD_MISSING',
    );
    const selected = apply(equipmentScene(), 'define_space_from_selection', {
      name: 'S',
      kind: 'hazardous',
      objectIds: ['P-201'],
      hazard: { zone: 21, dustGroup: 'IIIC', maxSurfaceTempC: 100 },
    });
    expect(Object.values(getSpaces(selected).spaces)[0]?.hazard).toMatchObject({ zone: 21 });
  });

  it('exports a dust zone to IFC with its group and temperature', () => {
    const doc = apply(equipmentScene(), 'define_space', dustZone(21, 'IIIB', 125));
    const ifc = data<{ ifc: string }>(doc, 'export_ifc', {}).ifc;
    expect(ifc).toContain("'HazardZone',$,IFCINTEGER(21)");
    expect(ifc).toContain("'DustGroup',$,IFCLABEL('IIIB')");
    expect(ifc).toContain("'MaxSurfaceTempC'");
  });
});

describe('set_ex_rating: dust and protection types', () => {
  it('stores a dust pair, a gas pair and the types of protection; both atmospheres in one rating', () => {
    const doc = apply(equipmentScene(), 'set_ex_rating', {
      objectIds: ['P-201'],
      category: 2,
      gasGroup: 'IIB',
      tClass: 'T4',
      dustGroup: 'IIIC',
      maxSurfaceTempC: 100,
      protection: ['d', 'tb', 'd'],
    });
    const rating = Object.values(getSpaces(doc).ratings)[0];
    expect(rating).toEqual({
      category: 2,
      gasGroup: 'IIB',
      tClass: 'T4',
      dustGroup: 'IIIC',
      maxSurfaceTempC: 100,
      protection: ['d', 'tb'],
    });
    expect(spacesErrors(doc.systems?.spaces)).toEqual([]);
  });

  it('refuses half pairs, no atmosphere, a bad temperature; is pure', () => {
    const doc = equipmentScene();
    expectRefusal(doc, 'set_ex_rating', { objectIds: ['P-201'], category: 1, gasGroup: 'IIA' }, 'SPC_RATING_INVALID');
    expectRefusal(doc, 'set_ex_rating', { objectIds: ['P-201'], category: 1, dustGroup: 'IIIA' }, 'SPC_RATING_INVALID');
    expectRefusal(doc, 'set_ex_rating', { objectIds: ['P-201'], category: 1 }, 'SPC_RATING_INVALID');
    expectRefusal(
      doc,
      'set_ex_rating',
      { objectIds: ['P-201'], category: 1, dustGroup: 'IIIA', maxSurfaceTempC: -3 },
      'SPC_RATING_INVALID',
    );
    expectPure(doc, () => execute(doc, 'set_ex_rating', { objectIds: ['P-201'], category: 2, dustGroup: 'IIIA', maxSurfaceTempC: 90 }));
  });

  it('rejects malformed rating records at load', () => {
    const doc = apply(equipmentScene(), 'set_ex_rating', { objectIds: ['P-201'], category: 2, gasGroup: 'IIB', tClass: 'T4' });
    const slice = doc.systems?.spaces as unknown as { ratings: Record<string, Record<string, unknown>> };
    const id = Object.keys(slice.ratings)[0] as string;
    const bad = (patch: Record<string, unknown>): string[] =>
      spacesErrors({ ...slice, ratings: { [id]: { ...slice.ratings[id], ...patch } } });
    expect(bad({ tClass: undefined }).join()).toContain('go together');
    expect(bad({ dustGroup: 'IIIA' }).join()).toContain('go together');
    expect(bad({ gasGroup: undefined, tClass: undefined }).join()).toContain('neither gas nor dust');
    expect(bad({ protection: ['zz'] }).length).toBeGreaterThan(0);
  });
});

describe('check_hazardous_areas: dust zones, EPL and types of protection', () => {
  it('flags unrated equipment in a dust zone and a gas-only rating (no dust rating)', () => {
    expect(findings(withDust(21, null))[0]?.message).toContain('no Ex rating');
    const gasOnly = findings(withDust(21, { category: 2, gasGroup: 'IIC', tClass: 'T6' }));
    expect(gasOnly).toHaveLength(1);
    expect(gasOnly[0]?.message).toContain('no dust rating');
  });

  it('applies the category (EPL) rule per dust zone: 20 needs Da, 21 Db or better, 22 Dc or better', () => {
    const ok = { dustGroup: 'IIIC', maxSurfaceTempC: 50 };
    expect(findings(withDust(20, { category: 1, ...ok }))).toEqual([]);
    expect(findings(withDust(20, { category: 2, ...ok }))[0]?.message).toContain('EPL Da');
    expect(findings(withDust(21, { category: 2, ...ok }))).toEqual([]);
    expect(findings(withDust(21, { category: 1, ...ok }))).toEqual([]);
    expect(findings(withDust(21, { category: 3, ...ok }))[0]?.message).toContain('EPL Db');
    expect(findings(withDust(22, { category: 3, ...ok }))).toEqual([]);
  });

  it('applies the dust group order IIIC > IIIB > IIIA and the surface temperature limit', () => {
    expect(findings(withDust(22, { category: 3, dustGroup: 'IIIC', maxSurfaceTempC: 100 }, 'IIIB'))).toEqual([]);
    expect(findings(withDust(22, { category: 3, dustGroup: 'IIIB', maxSurfaceTempC: 100 }, 'IIIB'))).toEqual([]);
    expect(findings(withDust(22, { category: 3, dustGroup: 'IIIA', maxSurfaceTempC: 100 }, 'IIIB'))[0]?.message).toContain(
      'does not cover',
    );
    expect(findings(withDust(22, { category: 3, dustGroup: 'IIIB', maxSurfaceTempC: 135 }, 'IIIB', 135))).toEqual([]);
    expect(findings(withDust(22, { category: 3, dustGroup: 'IIIB', maxSurfaceTempC: 150 }, 'IIIB', 135))[0]?.message).toContain(
      'exceeds the 135 C',
    );
    const multi = findings(withDust(20, { category: 3, dustGroup: 'IIIA', maxSurfaceTempC: 300 }, 'IIIC', 100));
    expect(multi[0]?.message.split(';')).toHaveLength(3);
  });

  it('checks the types of protection against the zone EPL (d is Gb at best, ia Ga, ta Da, tc Dc)', () => {
    const gasZone = (n: 0 | 1 | 2): CadDocument =>
      apply(equipmentScene(), 'define_space', {
        name: `Z${n}`,
        kind: 'hazardous',
        box: box([0, 0, 0], [3000, 4000, 3000]),
        hazard: { zone: n, gasGroup: 'IIA', tClass: 'T1' },
      });
    const rate = (doc: CadDocument, category: number, protection: string[]): CadDocument =>
      apply(doc, 'set_ex_rating', { objectIds: ['P-201'], category, gasGroup: 'IIC', tClass: 'T6', protection });
    expect(findings(rate(gasZone(0), 1, ['d']))[0]?.message).toContain('reach EPL Gb');
    expect(findings(rate(gasZone(0), 1, ['ia']))).toEqual([]);
    expect(findings(rate(gasZone(0), 1, ['d', 'ia']))).toEqual([]);
    expect(findings(rate(gasZone(1), 2, ['d']))).toEqual([]);
    expect(findings(rate(gasZone(1), 2, ['e', 'px']))).toEqual([]);
    expect(findings(rate(gasZone(1), 2, ['ic']))[0]?.message).toContain('reach EPL Gc');
    expect(findings(rate(gasZone(2), 3, ['ec']))).toEqual([]);
    expect(findings(rate(gasZone(2), 3, ['tb']))[0]?.message).toContain('not for gas');
    const dust = (n: 20 | 21 | 22, protection: string[], category: number): CadDocument =>
      apply(withDust(n, null), 'set_ex_rating', { objectIds: ['P-201'], category, dustGroup: 'IIIC', maxSurfaceTempC: 50, protection });
    expect(findings(dust(20, ['ta'], 1))).toEqual([]);
    expect(findings(dust(20, ['tb'], 1))[0]?.message).toContain('reach EPL Db');
    expect(findings(dust(21, ['tb'], 2))).toEqual([]);
    expect(findings(dust(22, ['tc'], 3))).toEqual([]);
    expect(findings(dust(22, ['d'], 3))[0]?.message).toContain('not for dust');
  });

  it('keeps the gas rules unchanged for a rating without protection types, reaches the To Do List, is pure', () => {
    const doc = withDust(21, null);
    expect(data<{ counts: { byCode: Record<string, number> } }>(doc, 'todo_list', { disciplines: ['spaces'] }).counts.byCode).toEqual({
      SPC_HAZARD_RATING: 1,
    });
    expectPure(doc, () => execute(doc, 'check_hazardous_areas', {}));
  });
});

describe('EPL tables', () => {
  it('maps zones to levels and types of protection to the level they reach', () => {
    expect([0, 1, 2].map((zone) => eplName('G', requiredRank({ zone: zone as 0 | 1 | 2, gasGroup: 'IIA', tClass: 'T1' })))).toEqual([
      'Ga',
      'Gb',
      'Gc',
    ]);
    expect(
      [20, 21, 22].map((zone) => eplName('D', requiredRank({ zone: zone as 20 | 21 | 22, dustGroup: 'IIIA', maxSurfaceTempC: 1 }))),
    ).toEqual(['Da', 'Db', 'Dc']);
    expect(bestReach(['d', 'e'], 'G')).toBe(2);
    expect(bestReach(['ic', 'ia'], 'G')).toBe(1);
    expect(bestReach(['ta'], 'G')).toBeNull();
    expect(ratingShortfalls({ zone: 22, dustGroup: 'IIIA', maxSurfaceTempC: 100 }, undefined)).toEqual(['no Ex rating (set_ex_rating)']);
  });
});

describe('protection types reach levels per atmosphere (IEC 60079-14 table)', () => {
  const table: Array<[string, 'G' | 'D', 1 | 2 | 3 | null]> = [
    ['d', 'G', 2],
    ['d', 'D', null],
    ['e', 'G', 2],
    ['e', 'D', null],
    ['ia', 'G', 1],
    ['ia', 'D', 1],
    ['ib', 'G', 2],
    ['ib', 'D', 2],
    ['ic', 'G', 3],
    ['ic', 'D', 3],
    ['ma', 'G', 1],
    ['ma', 'D', 1],
    ['mb', 'G', 2],
    ['mb', 'D', 2],
    ['mc', 'G', 3],
    ['mc', 'D', 3],
    ['o', 'G', 2],
    ['o', 'D', null],
    ['px', 'G', 2],
    ['px', 'D', 2],
    ['py', 'G', 2],
    ['py', 'D', 2],
    ['pz', 'G', 3],
    ['pz', 'D', 3],
    ['q', 'G', 2],
    ['q', 'D', null],
    ['ec', 'G', 3],
    ['ec', 'D', null],
    ['ta', 'G', null],
    ['ta', 'D', 1],
    ['tb', 'G', null],
    ['tb', 'D', 2],
    ['tc', 'G', null],
    ['tc', 'D', 3],
  ];
  it.each(table)('%s in %s atmospheres reaches %s', (type, atmosphere, rank) => {
    expect(bestReach([type as never], atmosphere)).toBe(rank);
  });

  it('intrinsic safety ia serves zone 20 (Da) and 0 (Ga); ic does not serve zone 20', () => {
    const rate = (n: 20 | 21, protection: string[]): CadDocument =>
      apply(withDust(n, null), 'set_ex_rating', { objectIds: ['P-201'], category: 1, dustGroup: 'IIIC', maxSurfaceTempC: 50, protection });
    expect(findings(rate(20, ['ia']))).toEqual([]);
    expect(findings(rate(20, ['ic']))[0]?.message).toContain('reach EPL Dc');
    expect(findings(rate(21, ['ib']))).toEqual([]);
  });

  it('records II 2G 3D: a gas category and its own dust category', () => {
    const rated = (n: 1 | 22): CadDocument =>
      apply(
        apply(
          equipmentScene(),
          'define_space',
          n === 1
            ? { name: 'G', kind: 'hazardous', box: box([0, 0, 0], [3000, 4000, 3000]), hazard: { zone: 1, gasGroup: 'IIA', tClass: 'T1' } }
            : dustZone(22),
        ),
        'set_ex_rating',
        { objectIds: ['P-201'], category: 2, dustCategory: 3, gasGroup: 'IIC', tClass: 'T6', dustGroup: 'IIIC', maxSurfaceTempC: 50 },
      );
    expect(findings(rated(1))).toEqual([]);
    expect(findings(rated(22))).toEqual([]);
    const dust21 = apply(withDust(21, null), 'set_ex_rating', {
      objectIds: ['P-201'],
      category: 2,
      dustCategory: 3,
      dustGroup: 'IIIC',
      maxSurfaceTempC: 50,
    });
    expect(findings(dust21)[0]?.message).toContain('category 3');
    expectRefusal(
      equipmentScene(),
      'set_ex_rating',
      { objectIds: ['P-201'], category: 2, dustCategory: 3, gasGroup: 'IIA', tClass: 'T1' },
      'SPC_RATING_INVALID',
    );
    const stored = Object.values(getSpaces(rated(1)).ratings)[0];
    expect(stored).toMatchObject({ category: 2, dustCategory: 3 });
    expect(spacesErrors(rated(1).systems?.spaces)).toEqual([]);
  });
});
