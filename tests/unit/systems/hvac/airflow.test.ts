/** HVAC follow-up: hvac_airflow_from_spaces (VC-HVC-06, 07, 08, 11): bases from space / room geometry and explicit rates, assignment to terminals, re-derivation. */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { airflowOf } from '@aec/systems/hvac/airflow/bases';
import { spaceQuantities } from '@aec/systems/hvac/airflow/spaceQuantities';
import { findSpace, getSpaces } from '@aec/systems/spaces/model';
import { hvacDocument } from '@aec/systems/hvac/document';
import { getHvac } from '@aec/systems/hvac/model';
import { hvacErrors } from '@aec/systems/hvac/validate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { ahuDoc, mainDoc, onlyRun } from './fixtures';

const HVC = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../../docs/systems/01-hvac/validation/data/expected_closed_forms.json'), 'utf8'),
) as Record<string, Record<string, Record<string, number> | number>>;
const vc = (id: string): Record<string, Record<string, number> | number> => HVC[id] as Record<string, Record<string, number> | number>;

const box = (name: string, sizeMm: [number, number, number], origin: [number, number] = [0, 0]): Record<string, unknown> => ({
  name,
  kind: 'area',
  box: { min: [origin[0], origin[1], 0], max: [origin[0] + sizeMm[0], origin[1] + sizeMm[1], sizeMm[2]] },
});

const spaceId = (doc: CadDocument, name: string): string => findSpace(getSpaces(doc), name)?.id as string;

const withSpace = (doc: CadDocument, name: string, size: [number, number, number], origin?: [number, number]): CadDocument =>
  apply(doc, 'define_space', box(name, size, origin));

interface Airflow {
  basis: string;
  totalM3s: number;
  spaces: Array<{
    id: string;
    name: string;
    source: string;
    areaM2: number;
    volumeM3: number;
    flowM3s: number;
    values: Record<string, number>;
    terminals?: Array<{ id: string; flowM3s: number }>;
  }>;
}

describe('airflow bases (VC-HVC-06, 07, 08, 11)', () => {
  const run = (doc: CadDocument, params: Record<string, unknown>): Airflow => data<Airflow>(doc, 'hvac_airflow_from_spaces', params);

  it('ASHRAE 62.1: Vbz = Rp Pz + Ra Az, Voz = Vbz / Ez (10 people, 100 m2: 55 and 68.75 L/s)', () => {
    const expected = vc('VC-HVC-06')['ashraeSI'] as Record<string, number>;
    const doc = withSpace(ahuDoc(), 'OFFICE', [10000, 10000, 3000]);
    const result = run(doc, {
      basis: 'ashrae_62_1',
      spaces: ['OFFICE'],
      people: 10,
      rpLsPerPerson: 2.5,
      raLsPerM2: 0.3,
      zoneEffectiveness: 0.8,
    });
    const [space] = result.spaces;
    expect(space?.values['vbzLs']).toBeCloseTo(expected['vbzLs'] as number, 9);
    expect(space?.values['vozLs']).toBeCloseTo(expected['vozLs'] as number, 9);
    expect(space?.flowM3s).toBeCloseTo((expected['vozLs'] as number) / 1000, 12);
    expect(space).toMatchObject({ id: spaceId(doc, 'OFFICE'), name: 'OFFICE', source: 'space', areaM2: 100, volumeM3: 300 });
    expect(result.totalM3s).toBeCloseTo(0.06875, 12);
  });

  it('EN 16798-1: q = n qp + A qB (1 person, 10 m2, category II: 10.5 L/s); people from a density or per space', () => {
    const expected = (vc('VC-HVC-06')['en16798CatII'] as Record<string, number>)['qLs'] as number;
    const doc = withSpace(withSpace(ahuDoc(), 'CELL', [5000, 2000, 3000]), 'CELL-2', [5000, 2000, 3000], [6000, 0]);
    const base = { basis: 'en_16798_1', qpLsPerPerson: 7, qbLsPerM2: 0.35 };
    expect(run(doc, { ...base, spaces: ['CELL'], people: 1 }).spaces[0]?.flowM3s).toBeCloseTo(expected / 1000, 12);
    expect(run(doc, { ...base, spaces: ['CELL'], peopleDensityPerM2: 0.1 }).spaces[0]?.flowM3s).toBeCloseTo(expected / 1000, 12);
    const mixed = run(doc, { ...base, spaces: ['CELL', 'CELL-2'], people: 1, peopleBySpace: { 'CELL-2': 3 } });
    expect(mixed.spaces.map((space) => space.values['qLs'])).toEqual([expected, 3 * 7 + 10 * 0.35]);
  });

  it('sensible load: P / (rho cp dT) with the system air density; altitude lowers the density and raises the flow', () => {
    const expected = vc('VC-HVC-07')['exactM3s'] as unknown as number;
    let doc = withSpace(ahuDoc(), 'DATA', [4000, 4000, 3000]);
    doc = apply(doc, 'create_hvac_system', { id: 'CRAH', type: 'supply' });
    doc = apply(doc, 'create_hvac_system', { id: 'HIGH', type: 'supply', altitudeM: 1500 });
    const params = { basis: 'sensible_load', spaces: ['DATA'], loadW: 10000, deltaTK: 8 };
    const standard = run(doc, { ...params, systemId: 'CRAH' });
    expect(standard.spaces[0]?.flowM3s).toBeCloseTo(expected, 3);
    expect(standard.spaces[0]?.values['densityKgM3']).toBeCloseTo(1.204, 6);
    expect(run(doc, { ...params, systemId: 'HIGH' }).spaces[0]?.flowM3s).toBeGreaterThan(
      (standard.spaces[0] as { flowM3s: number }).flowM3s,
    );
    expect(run(doc, { ...params, systemId: 'CRAH', specificHeatJPerKgK: 1000 }).spaces[0]?.flowM3s).toBeGreaterThan(expected);
    expect(run(doc, { ...params, systemId: 'CRAH', loadW: undefined, loadWBySpace: { DATA: 5000 } }).spaces[0]?.flowM3s).toBeCloseTo(
      expected / 2,
      3,
    );
  });

  it('IT load: 3.16 W / dT[degF] per rack (5 kW, 20 F: 790 cfm)', () => {
    const doc = withSpace(ahuDoc(), 'RACK', [1000, 1000, 2500]);
    const [space] = run(doc, { basis: 'it_load', spaces: ['RACK'], loadW: 5000, deltaTK: 20 / 1.8 }).spaces;
    expect(space?.values['flowCfm']).toBeCloseTo(vc('VC-HVC-07')['dataCentreCfm'] as unknown as number, 6);
    expect(space?.flowM3s).toBeCloseTo(790 * 0.00047194745, 9);
  });

  it('air changes: Q = V n / 3600 on a building room (level height) and a space (OR 90 m3: 20 ach 0.5, 22 ach 0.55 m3/s)', () => {
    const closed = vc('VC-HVC-08');
    let doc = apply(ahuDoc(), 'add_level', { name: 'L1', elevation: 0, height: 3000 });
    doc = apply(doc, 'add_room', {
      name: 'Theatre',
      number: 'OR1',
      boundary: [
        [0, 0],
        [6000, 0],
        [6000, 5000],
        [0, 5000],
      ],
    });
    const byRoom = run(doc, { basis: 'air_changes', spaces: ['Theatre'], ach: closed['orAchUs'] });
    expect(byRoom.spaces[0]).toMatchObject({ source: 'room', areaM2: 30, volumeM3: closed['roomM3'] });
    expect(byRoom.spaces[0]?.flowM3s).toBeCloseTo(closed['supplyM3s'] as number, 12);
    expect(run(doc, { basis: 'air_changes', spaces: ['OR1'], ach: closed['orAchUk'] }).spaces[0]?.flowM3s).toBeCloseTo(
      closed['supplyUkM3s'] as number,
      12,
    );
    expect(run(doc, { basis: 'air_changes', spaces: ['room-1'], ach: 20, roomHeightMm: 2600 }).spaces[0]?.volumeM3).toBeCloseTo(78, 9);
    const park = withSpace(ahuDoc(), 'PARK', [50000, 50000, 2600]);
    const ukPark = vc('VC-HVC-11')['carParkUk'] as Record<string, number>;
    const normal = run(park, { basis: 'air_changes', spaces: ['PARK'], ach: 6 }).spaces[0];
    expect(normal?.volumeM3).toBe(ukPark['volumeM3']);
    expect(normal?.flowM3s).toBeCloseTo(ukPark['normalM3s'] as number, 4);
    expect(run(park, { basis: 'air_changes', spaces: ['PARK'], ach: 10 }).spaces[0]?.flowM3s).toBeCloseTo(ukPark['fireM3s'] as number, 4);
  });

  it('a prism space measures its polygon area x height', () => {
    const doc = apply(ahuDoc(), 'define_space', {
      name: 'L-SHAPE',
      kind: 'zone',
      prism: {
        polygon: [
          [0, 0],
          [4000, 0],
          [4000, 2000],
          [2000, 2000],
          [2000, 4000],
          [0, 4000],
        ],
        zMin: 0,
        zMax: 3000,
      },
    });
    expect(spaceQuantities(doc, 'L-SHAPE')).toMatchObject({ areaM2: 12, volumeM3: 36 });
  });
});

describe('refusals', () => {
  const refuse = (doc: CadDocument, params: Record<string, unknown>, code: string): void => {
    expectRefusal(doc, 'hvac_airflow_from_spaces', params, code);
  };
  const doc = (): CadDocument => withSpace(ahuDoc(), 'S1', [4000, 4000, 3000]);

  it('HVC_SPACE_DATA_MISSING: unknown space, missing basis inputs (named), sensible load without a system', () => {
    refuse(doc(), { basis: 'air_changes', spaces: ['NOPE'], ach: 6 }, 'HVC_SPACE_DATA_MISSING');
    const missing = expectRefusal(
      doc(),
      'hvac_airflow_from_spaces',
      { basis: 'ashrae_62_1', spaces: ['S1'], people: 3 },
      'HVC_SPACE_DATA_MISSING',
    );
    expect(missing.summary).toContain('rpLsPerPerson');
    expect(missing.summary).toContain('zoneEffectiveness');
    refuse(doc(), { basis: 'air_changes', spaces: ['S1'] }, 'HVC_SPACE_DATA_MISSING');
    refuse(doc(), { basis: 'sensible_load', spaces: ['S1'], loadW: 1000, deltaTK: 8 }, 'HVC_SPACE_DATA_MISSING');
    refuse(doc(), { basis: 'en_16798_1', spaces: ['S1'], qpLsPerPerson: 7, qbLsPerM2: 0.35 }, 'HVC_SPACE_DATA_MISSING');
    const room = apply(ahuDoc(), 'add_room', {
      name: 'R',
      boundary: [
        [0, 0],
        [1000, 0],
        [1000, 1000],
        [0, 1000],
      ],
    });
    const building = room.building as unknown as { elements: Record<string, Record<string, unknown>> };
    const orphan = {
      ...room,
      building: {
        ...room.building,
        elements: { ...building.elements, 'room-1': { ...building.elements['room-1'], levelId: 'level-none' } },
      },
    } as unknown as CadDocument;
    refuse(orphan, { basis: 'air_changes', spaces: ['R'], ach: 6 }, 'HVC_SPACE_DATA_MISSING');
  });

  it('refuses a degenerate space, a host-less attached space and an out-of-range rate', () => {
    refuse(doc(), { basis: 'air_changes', spaces: ['S1'], ach: 0 }, 'HVC_AIRFLOW_INVALID');
    refuse(doc(), { basis: 'air_changes', spaces: ['S1'], ach: -2 }, 'HVC_AIRFLOW_INVALID');
    refuse(
      doc(),
      { basis: 'ashrae_62_1', spaces: ['S1'], people: 1, rpLsPerPerson: 2.5, raLsPerM2: 0.3, zoneEffectiveness: 0 },
      'HVC_AIRFLOW_INVALID',
    );
    refuse(doc(), { basis: 'en_16798_1', spaces: ['S1'], people: 0, qpLsPerPerson: 0, qbLsPerM2: 0 }, 'HVC_AIRFLOW_INVALID');
    refuse(doc(), { basis: 'it_load', spaces: ['S1'], loadW: 100, deltaTK: 0 }, 'HVC_AIRFLOW_INVALID');
  });

  it('refuses a non-mm document, an unknown system, assign without a system and bad shares', () => {
    refuse({ ...doc(), units: 'm' }, { basis: 'air_changes', spaces: ['S1'], ach: 6 }, 'HVC_UNITS_UNSUPPORTED');
    refuse(doc(), { basis: 'air_changes', spaces: ['S1'], ach: 6, systemId: 'NOPE' }, 'HVC_SYSTEM_UNKNOWN');
    refuse(doc(), { basis: 'air_changes', spaces: ['S1'], ach: 6, assign: true }, 'HVC_AIRFLOW_INVALID');
    refuse(doc(), { basis: 'air_changes', spaces: ['S1'], ach: 6, shares: { x: 0 } }, 'HVC_AIRFLOW_INVALID');
    const withSystem = apply(doc(), 'create_hvac_system', { id: 'SA-1', type: 'supply' });
    refuse(
      withSystem,
      { basis: 'air_changes', spaces: ['S1'], ach: 6, systemId: 'SA-1', assign: true, shares: { ghost: 1 } },
      'HVC_AIRFLOW_INVALID',
    );
  });

  it('the pure basis functions name missing and invalid inputs', () => {
    expect(airflowOf('air_changes', {}, { areaM2: 1, volumeM3: 1 }, null)).toEqual({ ok: false, missing: ['ach'], invalid: [] });
    expect(airflowOf('air_changes', { ach: Number.NaN }, { areaM2: 1, volumeM3: 1 }, null)).toMatchObject({ ok: false, invalid: ['ach'] });
    expect(airflowOf('sensible_load', { loadW: 1, deltaTK: 1 }, { areaM2: 1, volumeM3: 1 }, null)).toMatchObject({
      ok: false,
      missing: ['systemId'],
    });
  });
});

describe('assignment to terminals', () => {
  /** A 300 m3 space served by a main with an end diffuser and a side take-off, both marked for it. */
  function served(): { doc: CadDocument; terminals: string[]; zone: string; key: string } {
    let doc = withSpace(mainDoc({ diameterMm: 400 }), 'ZONE', [10000, 10000, 3000], [20000, 0]);
    const zone = spaceId(doc, 'ZONE');
    const run = onlyRun(doc).id;
    doc = apply(doc, 'add_air_terminal', {
      runId: run,
      port: 'end',
      type: 'diffuser',
      designFlowM3s: 0.1,
      spaceId: zone,
      pressureDropPa: 20,
    });
    doc = apply(doc, 'add_air_terminal', {
      runId: run,
      at: { leg: 1, distance: 2000 },
      type: 'grille',
      designFlowM3s: 0.1,
      spaceId: zone,
      pressureDropPa: 20,
    });
    return { doc, terminals: getHvac(doc).terminalOrder as string[], zone, key: `SA-1/${zone}` };
  }
  const flows = (doc: CadDocument): number[] => Object.values(getHvac(doc).terminals).map((terminal) => terminal.designFlowM3s);
  const ASSIGN = { basis: 'air_changes', spaces: ['ZONE'], ach: 6, systemId: 'SA-1', assign: true };

  it('without assign nothing changes: a report only', () => {
    const { doc } = served();
    const result = ok(doc, 'hvac_airflow_from_spaces', { ...ASSIGN, assign: undefined });
    expect(result.document).toBe(doc);
    expect(result.summary).toContain('not assigned');
    expect((result.data as Airflow).totalM3s).toBeCloseTo(0.5, 12);
  });

  it('assign stores the requirement and splits the flow equally over the terminals of the space', () => {
    const { doc, terminals, key } = served();
    const result = ok(doc, 'hvac_airflow_from_spaces', ASSIGN);
    const hvac = getHvac(result.document);
    expect(flows(result.document)).toEqual([0.25, 0.25]);
    expect(hvac.requirements?.[key]).toMatchObject({ basis: 'air_changes', values: { ach: 6 }, areaM2: 100, volumeM3: 300, flowM3s: 0.5 });
    expect(result.affected).toEqual([key, ...terminals]);
    expect((result.data as Airflow).spaces[0]?.terminals).toEqual(terminals.map((id) => ({ id, flowM3s: 0.25 })));
    expect(hvac.terminals[terminals[0] as string]?.loss).toEqual({ kind: 'rated', dpPa: 20, atM3s: 0.1 });
  });

  it('shares weight the split and must cover every terminal of the space; the weights are stored', () => {
    const { doc, terminals, key } = served();
    const [first, second] = terminals as [string, string];
    const weighted = apply(doc, 'hvac_airflow_from_spaces', { ...ASSIGN, shares: { [first]: 3, [second]: 1 } });
    expect(flows(weighted)).toEqual([0.375, 0.125]);
    expect(getHvac(weighted).requirements?.[key]?.shares).toEqual({ [first]: 3, [second]: 1 });
    expectRefusal(doc, 'hvac_airflow_from_spaces', { ...ASSIGN, shares: { [first]: 3 } }, 'HVC_AIRFLOW_INVALID', 'shares');
  });

  it('a space without terminals still records the requirement', () => {
    const base = withSpace(mainDoc({ diameterMm: 400 }), 'ZONE', [10000, 10000, 3000]);
    const assigned = apply(base, 'hvac_airflow_from_spaces', ASSIGN);
    expect(getHvac(assigned).requirements?.[`SA-1/${spaceId(base, 'ZONE')}`]?.flowM3s).toBe(0.5);
    expect(execute(base, 'hvac_airflow_from_spaces', ASSIGN).summary).toContain('none serves');
  });

  it('re-derives requirement and terminal flows when the space geometry changes, and on load', () => {
    const { doc, zone, key } = served();
    const assigned = apply(doc, 'hvac_airflow_from_spaces', ASSIGN);
    const slice = assigned.systems?.spaces as unknown as { spaces: Record<string, { shape: { box: { min: number[]; max: number[] } } }> };
    const space = slice.spaces[zone] as { shape: { box: { min: number[]; max: number[] } } };
    const resized = { ...space, shape: { box: { min: space.shape.box.min, max: [30000, 10000, 6000] } } };
    const taller = {
      ...assigned,
      systems: { ...assigned.systems, spaces: { ...slice, spaces: { ...slice.spaces, [zone]: resized } } },
    } as unknown as CadDocument;
    const reconciled = hvacDocument.reconcile?.(assigned, taller);
    expect(reconciled?.notes[0]).toContain('re-derived the airflow of 1 requirement');
    expect(flows(reconciled?.document as CadDocument)).toEqual([0.5, 0.5]);
    expect(getHvac(reconciled?.document as CadDocument).requirements?.[key]).toMatchObject({ volumeM3: 600, flowM3s: 1 });
    expect(reconciled?.affected).toContain(key);
    const unchanged = hvacDocument.reconcile?.(assigned, assigned);
    expect(unchanged?.document).toBe(assigned);
    expect(unchanged?.notes).toEqual([]);
    const gone = {
      ...assigned,
      systems: { ...assigned.systems, spaces: { ...slice, spaces: {}, spaceOrder: [] } },
    } as unknown as CadDocument;
    expect(getHvac(hvacDocument.reconcile?.(assigned, gone)?.document as CadDocument).requirements).toEqual({});
    const loaded = deserializeDocument(serializeDocument(assigned));
    expect(getHvac(loaded).requirements).toEqual(getHvac(assigned).requirements);
    expect(flows(loaded)).toEqual([0.25, 0.25]);
  });

  it('replays: the same command on the same document gives the same flows; the requirement validates on load', () => {
    const { doc, key } = served();
    const [a, b] = [apply(doc, 'hvac_airflow_from_spaces', ASSIGN), apply(doc, 'hvac_airflow_from_spaces', ASSIGN)];
    expect(getHvac(a)).toEqual(getHvac(b));
    const good = getHvac(a);
    expect(hvacErrors(good)).toEqual([]);
    const requirement = good.requirements?.[key];
    expect(hvacErrors({ ...good, requirements: { [key]: { ...requirement, systemId: 'NOPE' } } }).length).toBeGreaterThan(1);
    expect(hvacErrors({ ...good, requirements: { wrong: { ...requirement, shares: { ghost: 1 } } } }).length).toBeGreaterThan(1);
  });

  it('is pure', () => {
    const { doc } = served();
    expectPure(doc, () => execute(doc, 'hvac_airflow_from_spaces', ASSIGN));
  });
});
