/** Systems 03 SVC trapezes (S3P-HSP-05): VC-SVC-03 strut back-calculation, VC-SVC-04 symmetric trapeze, VC-SVC-05 unsymmetric, VC-SVC-07 rod selection; place_trapeze and its refusals. */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { getSupports } from '@aec/systems/supports/model';
import { checkStrut, pickConnector, simpleBeam, type CatalogRow } from '@aec/systems/supports/strut';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { BEAM_UNDERSIDE, GAP_MM, IN, LB, STRUT_CATALOG, p1000Params, trapezeScene } from './trapezeFixtures';

const VC = JSON.parse(
  readFileSync(
    path.resolve(__dirname, '../../../../docs/systems/03-services-coordination/validation/data/expected_closed_forms.json'),
    'utf8',
  ),
) as Record<string, Record<string, number | string>>;

const PSI = LB / (IN * IN);
const P1000 = STRUT_CATALOG.components[0] as (typeof STRUT_CATALOG.components)[number];
const rows = (type: string): CatalogRow[] =>
  STRUT_CATALOG.components.filter((row) => row.type === type).map((row) => ({ row: row as CatalogRow['row'], catalogId: 'struts' }));

interface TrapezeData {
  trapeze: Record<string, number | string> & {
    services: Array<{ xMm: number; loadN: number; spanM: number }>;
    rods: Array<{ lengthMm: number; tensionN: number; diameter: string; utilisation: number; bearsOn: string }>;
  };
}

describe('VC-SVC-03: strut catalogue back-calculation and the point-load rule', () => {
  it('a mid-span point load of the table value uses the whole allowable stress', () => {
    const fb = VC['VC-SVC-03'] as Record<string, number>;
    expect((1690 * 24) / (8 * 0.202)).toBeCloseTo(fb['fbPsi'] as number, 0);
    const row = { ...(P1000 as object), allowableStressMpa: (fb['fbPsi'] as number) * PSI } as CatalogRow['row'];
    const span = 24 * IN;
    const loads = [{ xMm: span / 2, loadN: (fb['midPointLoadLb'] as number) * LB }];
    const check = checkStrut(row, span, loads, simpleBeam(span, loads));
    expect(check.utilisation).toBeCloseTo(1, 3);
    expect((check.stressMpa as number) / PSI).toBeCloseTo(fb['fbPsi'] as number, 0);
  });
});

describe('VC-SVC-04: symmetric two-pipe trapeze', () => {
  it('stress, deflection and rod tension of the P1000 under two 300 lb pipes 9 in from each rod', () => {
    const scene = trapezeScene();
    const result = ok(scene.doc, 'place_trapeze', { ...p1000Params(scene), structureType: 'beam_clamp' });
    const row = (result.data as TrapezeData).trapeze;
    const expected = VC['VC-SVC-04'] as Record<string, number | string>;
    expect((row['stressMpa'] as number) / PSI).toBeCloseTo(expected['stressPsi'] as number, 0);
    expect(row['strutUtilisation']).toBeCloseTo(expected['utilisation'] as number, 3);
    expect(Math.round(row['spanOverDeflection'] as number)).toBe(expected['spanOverDeflection']);
    expect((row['deflectionMm'] as number) / IN).toBeCloseTo(expected['deflectionIn'] as number, 4);
    expect(row.services.map((service) => service.xMm)).toEqual([228.6, 685.8].map((value) => expect.closeTo(value, 6)));
    const [left, right] = row.rods;
    expect((left?.tensionN as number) / LB).toBeCloseTo(expected['rodTensionLb'] as number, 2);
    expect(right?.tensionN).toBeCloseTo(left?.tensionN as number, 9);
    expect(left?.diameter).toBe(expected['rodSize']);
    expect(left?.utilisation).toBeCloseTo(expected['rodUtilisation'] as number, 3);
    expect(left?.bearsOn).toContain('IPE300');
    expect(row['utilisation']).toBeCloseTo(0.5325, 3);
    expect(row['governing']).toBe('P1000');
    expect(result.summary).toContain('trapeze TZ-0001');
  });

  it('hangs both rods from the beam: strut top under the pipes, rod = beam underside - clamp - strut underside', () => {
    const scene = trapezeScene();
    const result = ok(scene.doc, 'place_trapeze', { ...p1000Params(scene), structureType: 'beam_clamp' });
    const row = (result.data as TrapezeData).trapeze;
    const top = 3000 - 114.3 / 2;
    expect(row['strutTopMm']).toBeCloseTo(top, 6);
    expect(row.rods[0]?.lengthMm).toBeCloseTo(BEAM_UNDERSIDE - 50 - (top - 41.3), 6);
    const trapeze = Object.values(getSupports(result.document).trapezes)[0];
    expect(trapeze).toMatchObject({ mark: 'TZ-0001', strut: 'P1000', mounting: 'hung', spanMm: 36 * IN });
    expect(trapeze).not.toHaveProperty('rods');
    expect(result.affected).toEqual([trapeze?.id, `${trapeze?.id}/body`]);
    expect(result.document.entities[`${trapeze?.id}/body`]?.kind).toBe('mesh');
  });

  it('the rod follows the steel when a closer beam appears (never stored)', () => {
    const scene = trapezeScene();
    const doc = apply(scene.doc, 'place_trapeze', p1000Params(scene));
    const rodOf = (source: typeof doc): number =>
      data<{ supports: Array<{ rods: Array<{ lengthMm: number }> }> }>(source, 'check_supports', {}).supports[0]?.rods[0]
        ?.lengthMm as number;
    const closer = apply(doc, 'add_steel_member', { start: [5000, -1000, 4150], end: [5000, 1500, 4150], profile: 'IPE300' });
    expect(rodOf(doc) - rodOf(closer)).toBeCloseTo(350, 6);
  });
});

describe('VC-SVC-05: unsymmetric multi-service trapeze (SI)', () => {
  const place = (strut: string): TrapezeData => {
    const scene = trapezeScene();
    return ok(scene.doc, 'place_trapeze', {
      strut,
      spanMm: 900,
      services: [{ runId: scene.runA, alongMm: 5000, loadN: 0 }],
      firstOffsetMm: 450,
      pointLoads: [
        { positionMm: 200, loadN: 2000, label: 'duct' },
        { positionMm: 600, loadN: 1000, label: 'tray' },
      ],
    }).data as TrapezeData;
  };

  it('reactions, moment and the utilisation of the MQ-41-L and the P1000', () => {
    const expected = VC['VC-SVC-05'] as Record<string, number>;
    const mq = place('MQ-41-L').trapeze;
    expect((mq['reactionLeftN'] as number) / 1000).toBeCloseTo(expected['reactionLeftKn'] as number, 4);
    expect((mq['reactionRightN'] as number) / 1000).toBeCloseTo(expected['reactionRightKn'] as number, 4);
    expect((mq['momentNm'] as number) / 1000).toBeCloseTo(expected['mMaxKnM'] as number, 5);
    expect(mq['strutUtilisation']).toBeCloseTo(expected['mq41lUtilisation'] as number, 3);
    const p1000 = place('P1000-SI').trapeze;
    expect(p1000['stressMpa']).toBeCloseTo(expected['p1000StressMpa'] as number, 2);
    expect(p1000['strutUtilisation']).toBeCloseTo(expected['p1000Utilisation'] as number, 3);
  });
});

describe('VC-SVC-07: rod selection by load and size limit', () => {
  const pick = (loadLb: number, dn: number): string | undefined => pickConnector(rows('rod'), undefined, loadLb * LB, dn)?.row.diameter;

  it('picks the smallest rod that carries the load and respects the 3/8 in limit to NPS 4', () => {
    const expected = VC['VC-SVC-07'] as Record<string, string>;
    expect(pick(650, 80)).toBe(expected['650lb_nps3']);
    expect(pick(1000, 80)).toBe(expected['1000lb_nps3']);
    expect(pick(1400, 80)).toBe(expected['1400lb_nps3']);
    expect(pick(650, 150)).toBe(expected['650lb_nps6']);
  });

  it('flags the largest row when nothing carries the load, and a fixed diameter it does not carry', () => {
    const none = pickConnector(rows('rod'), undefined, 5000 * LB, 80);
    expect(none).toMatchObject({ adequate: false, fixed: false });
    expect(none?.row.diameter).toBe('5/8');
    expect(pickConnector(rows('rod'), '3/8', 650 * LB, 150)).toMatchObject({ adequate: false, fixed: true });
    expect(pickConnector(rows('rod'), '9/16', 1, 80)).toBeNull();
    expect(pickConnector([], undefined, 1, 80)).toBeNull();
  });

  it('place_trapeze picks the rod by the tension of the recorded loads', () => {
    const scene = trapezeScene();
    const heavy = {
      ...p1000Params(scene),
      services: [
        { runId: scene.runA, alongMm: 5000, loadN: 2000 * LB },
        { runId: scene.runB, alongMm: 5000, loadN: 2000 * LB },
      ],
    };
    expect((ok(scene.doc, 'place_trapeze', heavy).data as TrapezeData).trapeze.rods[0]?.diameter).toBe('5/8');
  });
});

describe('place_trapeze refusals and purity', () => {
  it('refuses bad input with stable codes and leaves the document untouched', () => {
    const scene = trapezeScene();
    const good = p1000Params(scene);
    expectRefusal(scene.doc, 'place_trapeze', { ...good, spanMm: 0 }, 'HSP_TRAPEZE_SPAN');
    expectRefusal(scene.doc, 'place_trapeze', { ...good, services: [] }, 'HSP_TRAPEZE_GEOMETRY');
    expectRefusal(scene.doc, 'place_trapeze', { ...good, services: [{ runId: 'nope', alongMm: 1 }] }, 'HSP_LINE_UNKNOWN');
    expectRefusal(scene.doc, 'place_trapeze', { ...good, strut: 'NOPE' }, 'HSP_TRAPEZE_STRUT');
    expectRefusal(scene.doc, 'place_trapeze', { ...good, spanMm: 300 }, 'HSP_TRAPEZE_SPAN');
    expectRefusal(scene.doc, 'place_trapeze', { ...good, pointLoads: [{ positionMm: 5000, loadN: 1 }] }, 'HSP_TRAPEZE_SPAN');
    expectRefusal(scene.doc, 'place_trapeze', { ...good, pointLoads: [{ positionMm: 5, loadN: -1 }] }, 'HSP_TRAPEZE_SPAN');
    expectRefusal(scene.doc, 'place_trapeze', { ...good, services: [{ runId: scene.runA, alongMm: -1 }] }, 'HSP_POSITION_INVALID');
    expectRefusal(
      scene.doc,
      'place_trapeze',
      { ...good, memberId: 'B', reference: { kind: 'elevation', elevationMm: 5000 } },
      'HSP_REFERENCE_INVALID',
    );
    expectRefusal(scene.doc, 'place_trapeze', { ...good, memberId: 'NOPE' }, 'HSP_NO_STEEL');
    expectRefusal({ ...scene.doc, units: 'm' }, 'place_trapeze', good, 'HSP_UNITS_UNSUPPORTED');
    expectRefusal(trapezeScene(false).doc, 'place_trapeze', good, 'HSP_NO_STEEL');
    expectRefusal(scene.doc, 'place_trapeze', { ...good, structureType: 'nope' }, 'HSP_NO_COMPONENT_FOR_SIZE');
    expect(getSupports(scene.doc).trapezeOrder).toEqual([]);
  });

  it('refuses services that overlap on the strut or are not parallel', () => {
    const scene = trapezeScene();
    const good = p1000Params(scene);
    expectRefusal(
      scene.doc,
      'place_trapeze',
      {
        ...good,
        services: [
          { runId: scene.runA, alongMm: 5000 },
          { runId: scene.runA, alongMm: 6000 },
        ],
      },
      'HSP_TRAPEZE_GEOMETRY',
    );
    expectRefusal(scene.doc, 'place_trapeze', { ...good, services: [{ runId: scene.runA, alongMm: 1e9 }] }, 'HSP_LINE_UNKNOWN');
  });

  it('is pure', () => {
    const scene = trapezeScene();
    expectPure(scene.doc, () => execute(scene.doc, 'place_trapeze', p1000Params(scene)));
  });

  it('a second trapeze takes the next mark and id', () => {
    const scene = trapezeScene();
    const once = apply(scene.doc, 'place_trapeze', p1000Params(scene));
    const twice = apply(once, 'place_trapeze', { ...p1000Params(scene), services: [{ runId: scene.runA, alongMm: 5000, loadN: 100 }] });
    expect(Object.values(getSupports(twice).trapezes).map((item) => item.mark)).toEqual(['TZ-0001', 'TZ-0002']);
    expect(GAP_MM).toBeCloseTo(457.2, 9);
  });
});
