/** HVAC follow-up review fixes: spec replace vs covering, share weights and terminals joining a space, density re-derivation, fan on a branch, transition free sections, orphan requirements, round trips. */

import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { ratesOf } from '@aec/systems/hvac/airflow/assign';
import { hvacDocument } from '@aec/systems/hvac/document';
import { getHvac } from '@aec/systems/hvac/model';
import { hvacErrors } from '@aec/systems/hvac/validate';
import { findSpace, getSpaces } from '@aec/systems/spaces/model';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { GALV_SPEC, ahuDoc, mainDoc, onlyRun } from './fixtures';

const roundTrips = (doc: CadDocument): void => {
  const loaded = deserializeDocument(serializeDocument(doc));
  expect(getHvac(loaded)).toEqual(getHvac(doc));
};
const ROWS = [
  { id: 'WOOL', kind: 'insulation', material: 'wool', thicknessMm: 50, source: 's' },
  { id: 'LIN', kind: 'lining', material: 'liner', thicknessMm: 25, source: 's' },
];
const withRows = (rows: unknown[]): Record<string, unknown> => ({ spec: { ...GALV_SPEC, coverings: rows }, replace: true });

describe('spec replace vs run coverings', () => {
  const covered = (): CadDocument => {
    const doc = apply(ahuDoc(), 'import_hvac_spec', withRows(ROWS));
    return apply(mainDoc({ diameterMm: 400 }, doc), 'set_duct_covering', { systemId: 'SA-1', insulationId: 'WOOL', liningId: 'LIN' });
  };

  it('refuses a replace that drops a row, retypes it or fills the duct; a compatible replace round-trips', () => {
    const doc = covered();
    expectRefusal(doc, 'import_hvac_spec', { spec: GALV_SPEC, replace: true }, 'HVC_COVERING_INVALID');
    expectRefusal(doc, 'import_hvac_spec', withRows([{ ...ROWS[0], kind: 'lining' }, ROWS[1]]), 'HVC_COVERING_INVALID');
    expectRefusal(
      doc,
      'create_hvac_spec',
      { ...GALV_SPEC, coverings: [ROWS[0], { ...ROWS[1], thicknessMm: 250 }], replace: true },
      'HVC_COVERING_INVALID',
    );
    const thinner = apply(doc, 'import_hvac_spec', withRows([ROWS[0], { ...ROWS[1], thicknessMm: 10 }]));
    roundTrips(thinner);
    const cleared = apply(apply(doc, 'set_duct_covering', { systemId: 'SA-1', clear: ['insulation', 'lining'] }), 'import_hvac_spec', {
      spec: GALV_SPEC,
      replace: true,
    });
    roundTrips(cleared);
  });
});

function zoneDoc(): { doc: CadDocument; zone: string; run: string } {
  let doc = apply(mainDoc({ diameterMm: 400 }), 'define_space', {
    name: 'ZONE',
    kind: 'area',
    box: { min: [20000, 0, 0], max: [30000, 10000, 3000] },
  });
  const zone = findSpace(getSpaces(doc), 'ZONE')?.id as string;
  const run = onlyRun(doc).id;
  doc = apply(doc, 'add_air_terminal', {
    runId: run,
    port: 'end',
    type: 'diffuser',
    designFlowM3s: 0.1,
    spaceId: zone,
    pressureDropPa: 20,
  });
  return { doc, zone, run };
}
const flows = (doc: CadDocument): number[] => Object.values(getHvac(doc).terminals).map((terminal) => terminal.designFlowM3s);
const ASSIGN = { basis: 'air_changes', spaces: ['ZONE'], ach: 6, systemId: 'SA-1', assign: true };

describe('share weights', () => {
  it('a terminal joining a space re-splits its requirement, drops stale shares and says so', () => {
    const { doc, zone, run } = zoneDoc();
    const [first] = getHvac(doc).terminalOrder as [string];
    let next = apply(doc, 'hvac_airflow_from_spaces', { ...ASSIGN, shares: { [first]: 1 } });
    const added = execute(next, 'add_air_terminal', {
      runId: run,
      at: { leg: 1, distance: 2000 },
      type: 'grille',
      designFlowM3s: 0.1,
      spaceId: zone,
      pressureDropPa: 20,
    });
    expect(added.summary).toContain('re-split');
    expect(added.summary).toContain('share weights dropped');
    next = added.document;
    expect(flows(next)).toEqual([0.25, 0.25]);
    expect(getHvac(next).requirements?.[`SA-1/${zone}`]?.shares).toBeUndefined();
    expect(added.affected).toEqual(expect.arrayContaining([...getHvac(next).terminalOrder]));
    roundTrips(next);
    const without = execute(zoneDoc().doc, 'add_air_terminal', {
      runId: run,
      at: { leg: 1, distance: 2000 },
      type: 'grille',
      designFlowM3s: 0.1,
      pressureDropPa: 20,
    });
    expect(without.summary).not.toContain('re-split');
  });

  it('terminals added with equal shares re-derive on add; resizing the space afterwards stays finite and loads', () => {
    const { doc, zone, run } = zoneDoc();
    const assigned = apply(doc, 'hvac_airflow_from_spaces', ASSIGN);
    const added = apply(assigned, 'add_air_terminal', {
      runId: run,
      at: { leg: 1, distance: 2000 },
      type: 'grille',
      designFlowM3s: 0.1,
      spaceId: zone,
    });
    const spaces = added.systems?.spaces as unknown as { spaces: Record<string, { shape: { box: { min: number[]; max: number[] } } }> };
    const space = spaces.spaces[zone] as { shape: { box: { min: number[]; max: number[] } } };
    const bigger = {
      ...added,
      systems: {
        ...added.systems,
        spaces: {
          ...spaces,
          spaces: { ...spaces.spaces, [zone]: { ...space, shape: { box: { min: space.shape.box.min, max: [30000, 10000, 6000] } } } },
        },
      },
    } as unknown as CadDocument;
    const result = hvacDocument.reconcile?.(added, bigger);
    expect(flows(result?.document as CadDocument).every((flow) => Number.isFinite(flow) && flow > 0)).toBe(true);
    roundTrips(result?.document as CadDocument);
  });

  it('stale shares met by a reconcile (a terminal vanished) are dropped with a note', () => {
    const { doc, zone } = zoneDoc();
    const [first] = getHvac(doc).terminalOrder as [string];
    const assigned = apply(doc, 'hvac_airflow_from_spaces', { ...ASSIGN, shares: { [first]: 2 } });
    const hvac = getHvac(assigned);
    const stale = {
      ...assigned,
      systems: {
        ...assigned.systems,
        hvac: { ...hvac, requirements: { [`SA-1/${zone}`]: { ...hvac.requirements?.[`SA-1/${zone}`], shares: { [first]: 2, ghost: 1 } } } },
      },
    } as unknown as CadDocument;
    const result = hvacDocument.reconcile?.(assigned, stale);
    expect(result?.notes.join(' ')).toContain('share weights were dropped');
    expect(getHvac(result?.document as CadDocument).requirements?.[`SA-1/${zone}`]?.shares).toBeUndefined();
  });

  it('weights are bounded: huge or tiny ones are refused, the limits themselves load', () => {
    const { doc, zone, run } = zoneDoc();
    const two = apply(doc, 'add_air_terminal', {
      runId: run,
      at: { leg: 1, distance: 2000 },
      type: 'grille',
      designFlowM3s: 0.1,
      spaceId: zone,
    });
    const [a, b] = getHvac(two).terminalOrder as [string, string];
    expectRefusal(two, 'hvac_airflow_from_spaces', { ...ASSIGN, shares: { [a]: 1e308, [b]: 1e308 } }, 'HVC_AIRFLOW_INVALID', 'shares');
    expectRefusal(two, 'hvac_airflow_from_spaces', { ...ASSIGN, shares: { [a]: 1e-9, [b]: 1 } }, 'HVC_AIRFLOW_INVALID', 'shares');
    const edge = apply(two, 'hvac_airflow_from_spaces', { ...ASSIGN, shares: { [a]: 1e6, [b]: 1e-6 } });
    expect(flows(edge).every((flow) => flow > 0 && Number.isFinite(flow))).toBe(true);
    roundTrips(edge);
    const slice = getHvac(edge);
    const requirement = slice.requirements?.[`SA-1/${zone}`];
    expect(hvacErrors({ ...slice, requirements: { [`SA-1/${zone}`]: { ...requirement, shares: { [a]: 1e308 } } } }).length).toBeGreaterThan(
      0,
    );
  });

  it('validation refuses shares of a terminal that does not serve the space', () => {
    const { doc, zone, run } = zoneDoc();
    const other = apply(doc, 'add_air_terminal', {
      runId: run,
      at: { leg: 1, distance: 2000 },
      type: 'grille',
      designFlowM3s: 0.1,
      pressureDropPa: 5,
    });
    const assigned = apply(other, 'hvac_airflow_from_spaces', ASSIGN);
    const slice = getHvac(assigned);
    const stray = getHvac(assigned).terminalOrder[1] as string;
    const errors = hvacErrors({
      ...slice,
      requirements: { [`SA-1/${zone}`]: { ...slice.requirements?.[`SA-1/${zone}`], shares: { [stray]: 1 } } },
    });
    expect(errors.join(' ')).toContain('does not serve');
  });
});

describe('density and orphan requirements', () => {
  it('a head count from peopleDensityPerM2 is stored as the density and re-derived from the measured area', () => {
    const { doc, zone } = zoneDoc();
    const params = {
      basis: 'en_16798_1',
      spaces: ['ZONE'],
      peopleDensityPerM2: 0.1,
      qpLsPerPerson: 7,
      qbLsPerM2: 0.35,
      systemId: 'SA-1',
      assign: true,
    };
    const assigned = apply(doc, 'hvac_airflow_from_spaces', params);
    const requirement = getHvac(assigned).requirements?.[`SA-1/${zone}`];
    expect(requirement?.values).toMatchObject({ peopleDensityPerM2: 0.1 });
    expect(requirement?.values['people']).toBeUndefined();
    expect(ratesOf(requirement?.values ?? {}, 200).people).toBeCloseTo(20, 12);
    const spaces = assigned.systems?.spaces as unknown as { spaces: Record<string, { shape: { box: { min: number[]; max: number[] } } }> };
    const space = spaces.spaces[zone] as { shape: { box: { min: number[]; max: number[] } } };
    const doubled = {
      ...assigned,
      systems: {
        ...assigned.systems,
        spaces: {
          ...spaces,
          spaces: { ...spaces.spaces, [zone]: { ...space, shape: { box: { min: space.shape.box.min, max: [40000, 10000, 3000] } } } },
        },
      },
    } as unknown as CadDocument;
    const result = hvacDocument.reconcile?.(assigned, doubled);
    const after = getHvac(result?.document as CadDocument).requirements?.[`SA-1/${zone}`];
    expect(after?.areaM2).toBe(200);
    expect(after?.flowM3s).toBeCloseTo((0.1 * 200 * 7 + 200 * 0.35) / 1000, 12);
    const explicit = apply(doc, 'hvac_airflow_from_spaces', { ...params, peopleDensityPerM2: undefined, people: 4 });
    expect(getHvac(explicit).requirements?.[`SA-1/${zone}`]?.values['people']).toBe(4);
  });

  it('delete_space drops the orphaned requirement with a note; terminal flows stay', () => {
    const { doc, zone } = zoneDoc();
    const assigned = apply(doc, 'hvac_airflow_from_spaces', ASSIGN);
    const result = execute(assigned, 'delete_space', { spaceId: 'ZONE' });
    expect(result.rejected).toBeUndefined();
    expect(getHvac(result.document).requirements).toEqual({});
    expect(result.summary).toContain(`dropped the airflow requirement SA-1/${zone}`);
    expect(flows(result.document)).toEqual([0.5]);
    roundTrips(result.document);
  });
});

describe('fan on a branch, transitions, fan validation', () => {
  const fan = {
    curve: [
      { flowM3s: 0, pressurePa: 900 },
      { flowM3s: 1, pressurePa: 700 },
      { flowM3s: 2, pressurePa: 200 },
      { flowM3s: 3, pressurePa: 0 },
    ],
  };

  it('refuses a fanId whose fan sits on a branch or past an offtake, accepts one carrying the whole flow', () => {
    let doc = mainDoc({ diameterMm: 400 });
    const main = onlyRun(doc).id;
    doc = apply(doc, 'add_air_terminal', { runId: main, port: 'end', type: 'diffuser', designFlowM3s: 0.8, pressureDropPa: 20 });
    doc = apply(doc, 'route_duct', {
      systemId: 'SA-1',
      specId: 'GALV-LP',
      shape: 'round',
      size: { diameterMm: 250 },
      from: { run: main, atMm: 2000 },
      legs: [{ direction: '-Y', length: 2000 }],
    });
    const branch = getHvac(doc).runOrder[1] as string;
    doc = apply(doc, 'add_air_terminal', { runId: branch, port: 'end', type: 'grille', designFlowM3s: 0.2, pressureDropPa: 10 });
    const onBranch = apply(doc, 'insert_duct_component', { runId: branch, at: { leg: 0, distance: 1000 }, type: 'fan', fan });
    const branchFan = Object.values(getHvac(onBranch).components)[0]?.id as string;
    expectRefusal(onBranch, 'hvac_fan_point', { systemId: 'SA-1', fanId: branchFan }, 'HVC_FAN_INVALID', 'fanId');
    const past = apply(doc, 'insert_duct_component', { runId: main, at: { leg: 1, distance: 3000 }, type: 'fan', fan });
    expectRefusal(
      past,
      'hvac_fan_point',
      { systemId: 'SA-1', fanId: Object.values(getHvac(past).components)[0]?.id },
      'HVC_FAN_INVALID',
      'fanId',
    );
    const first = apply(doc, 'insert_duct_component', { runId: main, at: { leg: 0, distance: 1000 }, type: 'fan', fan });
    const point = data<{ designPoint: { flowM3s: number } }>(first, 'hvac_fan_point', {
      systemId: 'SA-1',
      fanId: Object.values(getHvac(first).components)[0]?.id,
    });
    expect(point.designPoint.flowM3s).toBeCloseTo(1, 12);
  });

  it('the slice validator applies the fan rules (a falling curve of three points)', () => {
    const doc = apply(mainDoc({ diameterMm: 400 }), 'insert_duct_component', {
      runId: onlyRun(mainDoc({ diameterMm: 400 })).id,
      at: { leg: 0, distance: 1000 },
      type: 'fan',
      fan,
    });
    const slice = getHvac(doc);
    const component = Object.values(slice.components)[0] as { id: string };
    const bad = {
      ...slice,
      components: {
        ...slice.components,
        [component.id]: {
          ...component,
          fan: {
            curve: [
              [0, 1],
              [1, 5],
              [2, 9],
            ],
          },
        },
      },
    };
    expect(hvacErrors(bad).join(' ')).toContain('must not rise');
    expect(
      hvacErrors({
        ...slice,
        components: {
          ...slice.components,
          [component.id]: {
            ...component,
            fan: {
              curve: [
                [0, 9],
                [1, 5],
              ],
            },
          },
        },
      }).join(' '),
    ).toContain('at least 3');
  });

  it('a lined run into an unlined run of the same sheet size pays the transition loss on the free-section change', () => {
    const spec = { ...GALV_SPEC, coverings: [{ id: 'LIN', kind: 'lining', material: 'liner', thicknessMm: 25, source: 's' }] };
    let doc = apply(ahuDoc(), 'import_hvac_spec', { spec, replace: true });
    doc = apply(doc, 'route_duct', {
      systemId: 'SA-1',
      specId: 'GALV-LP',
      shape: 'round',
      size: { diameterMm: 400 },
      from: { point: [2500, 0, 1500] },
      legs: [{ direction: '+X', length: 3000 }],
      liningId: 'LIN',
    });
    const first = onlyRun(doc).id;
    doc = apply(doc, 'route_duct', {
      systemId: 'SA-1',
      specId: 'GALV-LP',
      shape: 'round',
      size: { diameterMm: 400 },
      from: { run: first, atMm: 3000 },
      legs: [{ direction: '+X', length: 3000 }],
    });
    const second = getHvac(doc).runOrder[1] as string;
    doc = apply(doc, 'add_air_terminal', { runId: second, port: 'end', type: 'diffuser', designFlowM3s: 1, pressureDropPa: 0 });
    const paths = data<{ paths: Array<{ fittingPa: number }> }>(doc, 'hvac_pressure_drop', { systemId: 'SA-1' }).paths;
    const lined = apply(doc, 'set_duct_covering', { runIds: [second], liningId: 'LIN' });
    const same = data<{ paths: Array<{ fittingPa: number }> }>(lined, 'hvac_pressure_drop', { systemId: 'SA-1' }).paths;
    expect((paths[0] as { fittingPa: number }).fittingPa).toBeGreaterThan((same[0] as { fittingPa: number }).fittingPa);
  });
});

describe('every new command at its edges survives a save and load', () => {
  it('covering, airflow, fan, jet fans', () => {
    const { doc: base, zone, run } = zoneDoc();
    let doc = base;
    doc = apply(doc, 'import_hvac_spec', withRows(ROWS));
    doc = apply(doc, 'set_duct_covering', { runIds: [run], insulationId: 'WOOL', liningId: 'LIN' });
    doc = apply(doc, 'hvac_airflow_from_spaces', { ...ASSIGN, ach: 1e-3 });
    roundTrips(doc);
    doc = apply(doc, 'hvac_airflow_from_spaces', { ...ASSIGN, ach: 500 });
    roundTrips(doc);
    doc = apply(doc, 'insert_duct_component', {
      runId: run,
      at: { leg: 0, distance: 1000 },
      type: 'fan',
      fan: {
        curve: [
          { flowM3s: 0, pressurePa: 500 },
          { flowM3s: 1, pressurePa: 400 },
          { flowM3s: 2, pressurePa: 0 },
        ],
        efficiency: 1,
        source: 'x',
      },
    });
    roundTrips(doc);
    expect(getHvac(doc).requirements?.[`SA-1/${zone}`]?.flowM3s).toBeGreaterThan(0);
  });
});
