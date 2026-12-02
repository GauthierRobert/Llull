/** S3P-M3 review round: runs meeting end to end (angle, tee, cross), conduit bends between pull points, clash connections, convert_cable_tray guards, section vs spec, tiers. */

import { describe, expect, it } from 'vitest';
import { serializeDocument, deserializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { getElectrical, type ContainmentRun } from '@aec/systems/electrical/model';
import { electricalErrors } from '@aec/systems/electrical/validate';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { CONDUIT_SPEC, LADDER_SPEC, cableParams, check, equipmentDoc, routedDoc, withSpec } from './fixtures';

const FULL = { ...LADDER_SPEC, id: 'FULL', fittings: ['bend', 'reducer', 'tee', 'cross'], reducerLengthMm: 300 };
const base = { specId: 'FULL', type: 'ladder', widthMm: 300, segregation: 'lv_power' };
const run = (doc: CadDocument, from: number[], legs: unknown[], extra: Record<string, unknown> = {}): CadDocument =>
  apply(doc, 'route_containment', { ...base, from: { point: from }, legs, ...extra });
const ids = (doc: CadDocument): readonly string[] => getElectrical(doc).runOrder;
const clashes = (doc: CadDocument): Array<{ a: string; b: string; kind: string }> =>
  data<{ clashes: Array<{ a: string; b: string; kind: string }> }>(doc, 'check_clashes', {}).clashes;
const ours = (doc: CadDocument): Array<{ a: string; b: string }> =>
  clashes(doc).filter((clash) => clash.a.includes('crun') || clash.b.includes('crun'));

describe('runs meeting end to end', () => {
  it('collinear equal-section ends are a plain joint: accepted, no fitting, a cable routes through', () => {
    let doc = run(withSpec(equipmentDoc(), { ...FULL, fittings: ['bend'] }), [0, 0, 4000], [{ direction: '+X', length: 5000 }]);
    doc = run(doc, [5000, 0, 4000], [{ direction: '+X', length: 5000 }]);
    doc = apply(doc, 'import_cable_list', { rows: [{ ...cableParams('J-1'), from: [0, 0, 500], to: [10000, 0, 500] }] });
    expect(data<{ cables: Array<{ routedLengthMm: number }> }>(doc, 'route_cables', { all: true }).cables[0]?.routedLengthMm).toBeCloseTo(
      3500 + 10000 + 3500,
      6,
    );
    expect(data<{ fittings: unknown[] }>(doc, 'electrical_takeoff', {}).fittings).toEqual([]);
    expect(ours(doc)).toEqual([]);
  });

  it('two runs meeting at an angle are refused (ELC_NO_FITTING) even when the spec has bends; a hand-made angle is a finding with the cable routed through it', () => {
    const doc = run(withSpec(equipmentDoc(), { ...FULL, fittings: ['bend'] }), [0, 0, 4000], [{ direction: '+X', length: 5000 }]);
    const turn = [{ direction: '+Y', length: 5000 }];
    expectRefusal(doc, 'route_containment', { ...base, from: { point: [5000, 0, 4000] }, legs: turn }, 'ELC_NO_FITTING');
    const apart = run(doc, [5000, 0, 5000], turn);
    const electrical = getElectrical(apart);
    const moved = electrical.runs[ids(apart)[1] as string] as ContainmentRun;
    const injected: CadDocument = {
      ...apart,
      systems: {
        ...apart.systems,
        electrical: { ...electrical, runs: { ...electrical.runs, [moved.id]: { ...moved, start: [5000, 0, 4000] } } },
      },
    };
    const cabled = apply(
      apply(injected, 'import_cable_list', { rows: [{ ...cableParams('A-1', 60, 12), from: [0, 0, 500], to: [5000, 5000, 500] }] }),
      'route_cables',
      { all: true },
    );
    const findings = check(cabled).counts.byCode;
    expect(findings['ELC_NO_FITTING']).toBe(1);
  });

  it('three ends at a point are a tee, four a cross, each only with the host spec fitting; cables route through both', () => {
    const through = (spec: object): CadDocument =>
      run(
        run(withSpec(equipmentDoc(), spec), [0, 0, 4000], [{ direction: '+X', length: 5000 }]),
        [5000, 0, 4000],
        [{ direction: '+X', length: 5000 }],
      );
    const branchUp = { ...base, from: { point: [5000, 0, 4000] }, legs: [{ direction: '+Y', length: 5000 }] };
    expectRefusal(through({ ...FULL, fittings: ['bend'] }), 'route_containment', branchUp, 'ELC_NO_FITTING');
    const tee = apply(through(FULL), 'route_containment', branchUp);
    expect(data<{ fittings: Array<{ kind: string }> }>(tee, 'electrical_takeoff', {}).fittings.map((fit) => fit.kind)).toEqual(['tee']);
    const cabled = apply(tee, 'import_cable_list', { rows: [{ ...cableParams('T-1', 20, 8), from: [0, 0, 500], to: [5000, 5000, 500] }] });
    expect(
      data<{ cables: Array<{ routedLengthMm: number }> }>(cabled, 'route_cables', { all: true }).cables[0]?.routedLengthMm,
    ).toBeCloseTo(3500 + 5000 + 5000 + 3500, 6);
    expect(ours(tee)).toEqual([]);
    const down = { ...base, from: { point: [5000, 0, 4000] }, legs: [{ direction: '-Y', length: 5000 }] };
    expectRefusal(
      apply(through({ ...FULL, fittings: ['bend', 'tee'] }), 'route_containment', branchUp),
      'route_containment',
      down,
      'ELC_NO_FITTING',
    );
    const cross = apply(tee, 'route_containment', down);
    expect(data<{ fittings: Array<{ kind: string }> }>(cross, 'electrical_takeoff', {}).fittings.map((fit) => fit.kind)).toEqual(['cross']);
    const through2 = apply(cross, 'import_cable_list', {
      rows: [{ ...cableParams('X-1', 20, 8), from: [5000, 5000, 500], to: [5000, -5000, 500] }],
    });
    expect(
      data<{ cables: Array<{ routedLengthMm: number }> }>(through2, 'route_cables', { all: true }).cables.find(() => true)?.routedLengthMm,
    ).toBeGreaterThan(0);
  });

  it('a run that leaves back over the run it meets (parallel ends) is an angle', () => {
    const doc = run(withSpec(equipmentDoc(), FULL), [0, 0, 4000], [{ direction: '+X', length: 5000 }]);
    expectRefusal(
      doc,
      'route_containment',
      { ...base, from: { point: [5000, 0, 4000] }, legs: [{ direction: '-X', length: 2000 }] },
      'ELC_NO_FITTING',
    );
  });
});

describe('ELC_CONDUIT_BENDS between pull points', () => {
  const spec = { ...CONDUIT_SPEC, fittings: ['bend', 'tee'] };
  const conduit = (doc: CadDocument, from: number[], legs: unknown[]): CadDocument =>
    apply(doc, 'route_containment', { specId: 'EMT', type: 'conduit', size: '1', segregation: 'lv_power', from: { point: from }, legs });
  const total = (doc: CadDocument): number[] =>
    check(doc)
      .findings.filter((f) => f.code === 'ELC_CONDUIT_BENDS')
      .map((f) => Number(f.detail['totalDeg']));
  const turns = (n: number): unknown[] => Array.from({ length: n + 1 }, (_, k) => ({ direction: k % 2 === 0 ? '+X' : '+Y', length: 2000 }));

  it('270 + 270 degrees in two runs joined collinear are 540 between pull points; each run alone is allowed', () => {
    let doc = withSpec(equipmentDoc(), spec);
    doc = conduit(
      doc,
      [0, 0, 4000],
      [
        { direction: '+X', length: 2000 },
        { direction: '+Y', length: 2000 },
        { direction: '-X', length: 2000 },
        { direction: '+Y', length: 2000 },
      ],
    );
    expect(total(doc)).toEqual([]);
    doc = conduit(
      doc,
      [0, 4000, 4000],
      [
        { direction: '+Y', length: 2000 },
        { direction: '+X', length: 2000 },
        { direction: '+Y', length: 2000 },
        { direction: '-X', length: 2000 },
      ],
    );
    expect(total(doc)).toEqual([540]);
  });

  it('4 x 90 + 45 split over two runs is 405', () => {
    let doc = withSpec(equipmentDoc(), spec);
    doc = conduit(
      doc,
      [0, 0, 4000],
      [
        { direction: '+X', length: 2000 },
        { direction: '+Y', length: 2000 },
        { direction: '-X', length: 2000 },
      ],
    );
    doc = conduit(
      doc,
      [0, 2000, 4000],
      [
        { direction: '-X', length: 2000 },
        { direction: '+Y', length: 2000 },
        { direction: '+X', length: 2000 },
        { direction: [1, 1, 0], length: 2000 },
      ],
    );
    expect(total(doc)).toEqual([405]);
  });

  it('a tee inside a run is a pull point: 450 degrees in one run split by a tee give 180 and 270', () => {
    let doc = withSpec(equipmentDoc(), spec);
    doc = conduit(doc, [0, 0, 4000], turns(5));
    expect(total(doc)).toEqual([450]);
    const id = ids(doc)[0] as string;
    const branched = apply(doc, 'route_containment', {
      specId: 'EMT',
      type: 'conduit',
      size: '1',
      segregation: 'lv_power',
      from: { run: id, at: 7500 },
      legs: [{ direction: '+Z', length: 2000 }],
    });
    expect(total(branched)).toEqual([]);
  });
});

describe('check_clashes ignores the connections made by design', () => {
  it('a tee, a joint and a converted tray (against the legacy element it was made from) give no clash', () => {
    let doc = run(withSpec(equipmentDoc(), FULL), [0, 0, 4000], [{ direction: '+X', length: 10000 }]);
    doc = apply(doc, 'route_containment', { ...base, from: { run: ids(doc)[0], at: 4000 }, legs: [{ direction: '+Y', length: 5000 }] });
    doc = run(doc, [10000, 0, 4000], [{ direction: '+X', length: 3000 }]);
    expect(ours(doc)).toEqual([]);
    let legacy = apply(withSpec(equipmentDoc(), FULL), 'add_cable_tray', {
      points: [
        [0, 0, 4000],
        [5000, 0, 4000],
      ],
      width: 300,
      height: 60,
      system: 'power',
    });
    legacy = apply(legacy, 'convert_cable_tray', { specId: 'FULL', all: true, segregation: 'lv_power' });
    expect(clashes(legacy).filter((clash) => clash.a.includes('crun') || clash.b.includes('crun'))).toEqual([]);
  });
});

describe('convert_cable_tray guards', () => {
  const legacy = (spec: object = FULL): CadDocument => {
    let doc = withSpec(equipmentDoc(), spec);
    doc = apply(doc, 'add_cable_tray', {
      points: [
        [0, 0, 4000],
        [10000, 0, 4000],
      ],
      width: 300,
      height: 60,
      system: 'power',
    });
    return apply(doc, 'add_cable_tray', {
      points: [
        [4000, 0, 4000],
        [4000, 5000, 4000],
      ],
      width: 300,
      height: 60,
      system: 'power',
    });
  };

  it('converts a duplicated element id once and refuses a spec without a tray type', () => {
    const doc = legacy();
    const once = apply(doc, 'convert_cable_tray', { specId: 'FULL', elementIds: ['tray-1', 'tray-1'], segregation: 'lv_power' });
    expect(getElectrical(once).runOrder).toHaveLength(1);
    expectRefusal(
      apply(doc, 'import_containment_spec', { spec: CONDUIT_SPEC }),
      'convert_cable_tray',
      { specId: 'EMT', all: true, segregation: 'lv_power' },
      'ELC_ROUTE_INVALID',
    );
  });

  it('refuses a conversion whose runs would meet in a tee the spec lacks, and makes it when the spec has one', () => {
    expectRefusal(
      legacy({ ...FULL, fittings: ['bend'] }),
      'convert_cable_tray',
      { specId: 'FULL', all: true, segregation: 'lv_power' },
      'ELC_NO_FITTING',
    );
    const converted = apply(legacy(), 'convert_cable_tray', { specId: 'FULL', all: true, segregation: 'lv_power' });
    expect(data<{ fittings: Array<{ kind: string }> }>(converted, 'electrical_takeoff', {}).fittings.map((fit) => fit.kind)).toEqual([
      'tee',
    ]);
  });
});

describe('sections against the spec, tiers', () => {
  it('a spec replaced without the width or conduit size of a routed run breaks it with a named finding', () => {
    const doc = routedDoc();
    const noWidth = apply(doc, 'import_containment_spec', { spec: { ...LADDER_SPEC, widthsMm: [150] }, replace: true });
    expect(check(noWidth).counts.byCode['ELC_ROUTE_INVALID']).toBe(1);
    const noType = apply(doc, 'import_containment_spec', { spec: { ...LADDER_SPEC, types: ['tray'] }, replace: true });
    expect(check(noType).counts.byCode['ELC_ROUTE_INVALID']).toBe(1);
  });

  it('refuses tiers closer than the section height and more tiers than one call allows', () => {
    const doc = withSpec(equipmentDoc(), FULL);
    const legs = [{ direction: '+X', length: 5000 }];
    expectRefusal(
      doc,
      'route_containment',
      { ...base, from: { point: [0, 0, 4000] }, legs, tiers: { count: 2, pitchMm: 50 } },
      'ELC_ROUTE_INVALID',
      'tiers.pitchMm',
    );
    expectRefusal(
      doc,
      'route_containment',
      { ...base, from: { point: [0, 0, 4000] }, legs, tiers: { count: 13, pitchMm: 400 } },
      'ELC_ROUTE_INVALID',
      'tiers.count',
    );
  });

  it('IFC fitting ids are unique for several reducers and tees', () => {
    let doc = run(withSpec(equipmentDoc(), FULL), [0, 0, 4000], [{ direction: '+X', length: 5000 }]);
    doc = run(doc, [5000, 0, 4000], [{ direction: '+X', length: 5000 }], { widthMm: 150 });
    doc = run(doc, [0, 10000, 4000], [{ direction: '+X', length: 5000 }]);
    doc = run(doc, [5000, 10000, 4000], [{ direction: '+X', length: 5000 }], { widthMm: 150 });
    doc = apply(doc, 'route_containment', { ...base, from: { run: ids(doc)[0], at: 1000 }, legs: [{ direction: '+Y', length: 3000 }] });
    doc = apply(doc, 'route_containment', { ...base, from: { run: ids(doc)[0], at: 1500 }, legs: [{ direction: '+Y', length: 3000 }] });
    const ifc = data<{ ifc: string }>(doc, 'export_ifc', {}).ifc;
    const guids = [...ifc.matchAll(/=IFCCABLECARRIERFITTING\('([^']+)'/g)].map((match) => match[1]);
    expect(guids).toHaveLength(4);
    expect(new Set(guids).size).toBe(4);
  });
});

describe('load validation of run bodies and references', () => {
  const slice = (): ReturnType<typeof getElectrical> => getElectrical(routedDoc());
  const first = (): ContainmentRun => Object.values(slice().runs)[0] as ContainmentRun;
  const withRun = (patch: Partial<ContainmentRun>): string[] =>
    electricalErrors({ ...slice(), runs: { [first().id]: { ...first(), ...patch } } });

  it('refuses entity ids that are not bodies of the run, duplicates, id / key mismatches, unlisted runs, unknown tierOf and converted runs', () => {
    expect(withRun({ entityIds: ['box-7.1'] })[0]).toContain('is not a body of this run');
    expect(withRun({ entityIds: [`${first().id}/seg-0`, `${first().id}/seg-0`] }).join()).toContain('listed twice');
    expect(withRun({ id: 'other' }).join()).toContain('differs from its key');
    expect(electricalErrors({ ...slice(), runOrder: [] }).join()).toContain('is missing');
    expect(withRun({ tierOf: 'ghost' }).join()).toContain('tierOf');
    expect(electricalErrors({ ...slice(), converted: { 'tray-1': ['ghost'] } }).join()).toContain('does not exist');
    expect(electricalErrors({ ...slice(), runOrder: [...slice().runOrder, ...slice().runOrder] }).join()).toContain('duplicate');
  });

  it('a saved file whose run lists a user entity is refused on load, so that entity is never deleted as a stale body', () => {
    const doc = apply(routedDoc(), 'add_box', { size: [1, 1, 1] });
    const box = Object.keys(doc.entities).find((id) => id.startsWith('box'))!;
    const saved = JSON.parse(serializeDocument(doc)) as {
      document: { systems: { electrical: { runs: Record<string, { entityIds: string[] }> } } };
    };
    Object.values(saved.document.systems.electrical.runs)[0]!.entityIds.push(box);
    expect(() => deserializeDocument(JSON.stringify(saved))).toThrow(/entityIds: box-\d+\.\d+ is not a body of this run/);
  });
});

describe('clash source and execute purity of the new paths', () => {
  it('refuses a document change nothing: a failed route leaves the same document', () => {
    const doc = withSpec(equipmentDoc(), FULL);
    const result = execute(doc, 'route_containment', { ...base, from: { run: 'nope', at: 5 }, legs: [{ direction: '+Y', length: 5000 }] });
    expect(result.document).toBe(doc);
  });
});

describe('review round 2: corners, legacy corners, extension, frozen geometry, clash scope', () => {
  const FIT = { ...FULL, fittings: ['bend'] };

  it('a run ending on a bend corner of another is an angle: refused, a finding when hand-made, and nothing joins there in the graph', () => {
    const host = run(
      withSpec(equipmentDoc(), FIT),
      [0, 0, 4000],
      [
        { direction: '+X', length: 5000 },
        { direction: '+Y', length: 5000 },
      ],
    );
    expectRefusal(
      host,
      'route_containment',
      { ...base, from: { point: [5000, 0, 4000] }, legs: [{ direction: '+X', length: 5000 }] },
      'ELC_NO_FITTING',
    );
    const apart = run(host, [5000, 0, 5000], [{ direction: '+X', length: 5000 }]);
    const slice = getElectrical(apart);
    const second = slice.runs[ids(apart)[1] as string] as ContainmentRun;
    const injected: CadDocument = {
      ...apart,
      systems: { ...apart.systems, electrical: { ...slice, runs: { ...slice.runs, [second.id]: { ...second, start: [5000, 0, 4000] } } } },
    };
    const cable = apply(injected, 'import_cable_list', {
      rows: [{ ...cableParams('V-1', 60, 12), from: [0, 0, 500], to: [10000, 0, 500] }],
    });
    expectRefusal(cable, 'route_cables', { all: true }, 'ELC_UNROUTABLE');
    const report = check(cable);
    expect(report.counts.byCode['ELC_NO_FITTING']).toBe(1);
    expect(report.findings.filter((finding) => finding.code === 'ELC_OPEN_END').map((finding) => finding.detail['end'])).toEqual([
      'end',
      'end',
    ]);
  });

  it('legacy trays that meet at an L corner convert into one run with one bend; collinear trays merge', () => {
    let doc = withSpec(equipmentDoc(), FIT);
    doc = apply(doc, 'add_cable_tray', {
      points: [
        [0, 0, 4000],
        [5000, 0, 4000],
      ],
      width: 300,
      height: 60,
      system: 'power',
    });
    doc = apply(doc, 'add_cable_tray', {
      points: [
        [5000, 0, 4000],
        [5000, 5000, 4000],
      ],
      width: 300,
      height: 60,
      system: 'power',
    });
    const converted = apply(doc, 'convert_cable_tray', { specId: 'FULL', all: true, segregation: 'lv_power' });
    const slice = getElectrical(converted);
    expect(slice.runOrder).toHaveLength(1);
    expect(slice.runs[slice.runOrder[0] as string]?.legs).toHaveLength(2);
    expect(slice.converted).toEqual({ 'tray-1': slice.runOrder, 'tray-2': slice.runOrder });
    expect(check(converted).counts.byCode['ELC_NO_FITTING']).toBeUndefined();
    expect(data<{ fittings: unknown[] }>(converted, 'electrical_takeoff', {}).fittings).toEqual([
      { kind: 'bend', type: 'tray', angleDeg: 90, count: 1 },
    ]);
    const straight = apply(doc, 'add_cable_tray', {
      points: [
        [5000, 5000, 4000],
        [5000, 9000, 4000],
      ],
      width: 300,
      height: 60,
      system: 'power',
    });
    const merged = getElectrical(apply(straight, 'convert_cable_tray', { specId: 'FULL', all: true, segregation: 'lv_power' }));
    expect(merged.runs[merged.runOrder[0] as string]?.legs.map((leg) => leg.length)).toEqual([5000, 9000]);
    const mixed = apply(doc, 'convert_cable_tray', { specId: 'FULL', all: true, classBySystem: { power: 'lv_power' } });
    expect(getElectrical(mixed).runOrder).toHaveLength(1);
  });

  it('continues a run from its end: the turn gets a spec bend, the run keeps its id and the cable path through its first leg stays valid', () => {
    let doc = run(withSpec(equipmentDoc(), FIT), [0, 0, 4000], [{ direction: '+X', length: 5000 }]);
    doc = apply(
      apply(doc, 'import_cable_list', { rows: [{ ...cableParams('E-1', 20, 8), from: [0, 0, 500], to: [5000, 0, 500] }] }),
      'route_cables',
      { all: true },
    );
    const id = ids(doc)[0] as string;
    const extended = apply(doc, 'route_containment', { ...base, from: { run: id, end: 'end' }, legs: [{ direction: '+Y', length: 5000 }] });
    expect(ids(extended)).toEqual([id]);
    expect(getElectrical(extended).runs[id]?.legs).toHaveLength(2);
    expect(getElectrical(extended).runs[id]?.entityIds).toContain(`${id}/bend-1`);
    expect(check(extended).counts.byCode['ELC_ROUTE_BROKEN']).toBeUndefined();
    const longer = apply(
      apply(extended, 'import_cable_list', { rows: [{ ...cableParams('E-2', 20, 8), from: [0, 0, 500], to: [5000, 5000, 500] }] }),
      'route_cables',
      { cableIds: ['E-2'] },
    );
    expect(getElectrical(longer).paths[getElectrical(longer).cableOrder[1] as string]?.routedLengthMm).toBeCloseTo(3500 + 10000 + 3500, 6);
  });

  it('continues a run from its start (legs given outward from the start); the stored cable paths through it are renumbered and stay valid', () => {
    let doc = run(withSpec(equipmentDoc(), FIT), [0, 0, 4000], [{ direction: '+X', length: 5000 }]);
    doc = apply(
      apply(doc, 'import_cable_list', { rows: [{ ...cableParams('S-1', 20, 8), from: [0, 0, 500], to: [5000, 0, 500] }] }),
      'route_cables',
      { all: true },
    );
    const id = ids(doc)[0] as string;
    const extended = apply(doc, 'route_containment', {
      ...base,
      from: { run: id, end: 'start' },
      legs: [{ direction: '-Y', length: 3000 }],
    });
    const slice = getElectrical(extended).runs[id] as ContainmentRun;
    expect(slice.start).toEqual([0, -3000, 4000]);
    expect(slice.legs.map((leg) => leg.direction)).toEqual(['+Y', '+X']);
    expect(check(extended).counts.byCode['ELC_ROUTE_BROKEN']).toBeUndefined();
    expect(Object.values(getElectrical(extended).paths)[0]?.edgeIds).toEqual([`${id}/s1/p0`]);
  });

  it('refuses an extension that does not match the run, reverses on it, has no bend radius or is given with at', () => {
    const doc = run(withSpec(equipmentDoc(), FIT), [0, 0, 4000], [{ direction: '+X', length: 5000 }]);
    const id = ids(doc)[0] as string;
    const go = (extra: Record<string, unknown>, from: Record<string, unknown> = { run: id, end: 'end' }): ReturnType<typeof execute> =>
      execute(doc, 'route_containment', { ...base, from, legs: [{ direction: '+Y', length: 5000 }], ...extra });
    expect(go({}, { run: 'nope', end: 'end' }).error?.code).toBe('ELC_ROUTE_INVALID');
    expect(go({ specId: 'OTHER' }).error?.code).toBe('ELC_ROUTE_INVALID');
    expect(go({ type: 'tray' }).error?.code).toBe('ELC_ROUTE_INVALID');
    expect(go({ segregation: 'data' }).summary).toContain('cannot be data');
    expect(go({ widthMm: 150 }).error?.code).toBe('ELC_ROUTE_INVALID');
    expect(go({ segregation: undefined, barriers: [100], classes: ['lv_power', 'data'] }).error?.code).toBe('ELC_ROUTE_INVALID');
    expect(go({ tiers: { count: 2, pitchMm: 400 } }).error?.code).toBe('ELC_TIERS_UNSUPPORTED');
    expect(go({ legs: [] }).error?.code).toBe('ELC_ROUTE_INVALID');
    expect(go({ legs: [{ direction: '-X', length: 2000 }] }).error?.code).toBe('ELC_ROUTE_INVALID');
    expect(go({ legs: [{ direction: '+Y', length: 5000, widthMm: 275 }] }).error?.code).toBe('ELC_ROUTE_INVALID');
    expect(go({}, { run: id, end: 'start', at: 100 }).error?.code).toBe('ELC_ROUTE_INVALID');
    expect(go({ legs: [{ direction: '+Y', length: 5000, widthMm: 150 }] }, { run: id, end: 'start' }).error?.code).toBe(
      'ELC_ROUTE_INVALID',
    );
    expect(go({ legs: [{ direction: [0, 0, 0], length: 5000 }] }, { run: id, end: 'start' }).error?.code).toBe('ELC_ROUTE_INVALID');
    const noRadius = apply(doc, 'import_containment_spec', { spec: { ...FIT, horizontalBendRadiusMm: undefined }, replace: true });
    expectRefusal(
      noRadius,
      'route_containment',
      { ...base, from: { run: id, end: 'end' }, legs: [{ direction: '+Y', length: 5000 }] },
      'ELC_NO_FITTING',
    );
    const before = JSON.stringify(doc);
    execute(doc, 'route_containment', { ...base, from: { run: id, end: 'end' }, legs: [{ direction: '+Y', length: 5000 }] });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('extends a run with a section change (a reducer at the new leg) and a start extension needs none', () => {
    const doc = run(withSpec(equipmentDoc(), FULL), [0, 0, 4000], [{ direction: '+X', length: 5000 }]);
    const id = ids(doc)[0] as string;
    const extended = apply(doc, 'route_containment', {
      ...base,
      from: { run: id, end: 'end' },
      legs: [{ direction: '+X', length: 3000, widthMm: 150 }],
    });
    expect(getElectrical(extended).runs[id]?.entityIds).toContain(`${id}/reducer-1`);
  });

  it('the memoised run geometry is frozen, deep enough that an in-place edit throws', async () => {
    const { runGeometry } = await import('@aec/systems/electrical/route/runGeometry');
    const doc = run(
      withSpec(equipmentDoc(), FIT),
      [0, 0, 4000],
      [
        { direction: '+X', length: 5000 },
        { direction: '+Y', length: 5000 },
      ],
    );
    const slice = getElectrical(doc);
    const geometry = runGeometry(slice.runs[ids(doc)[0] as string] as ContainmentRun, slice.specs['FULL']!);
    if (!geometry.ok) throw new Error('geometry');
    expect(
      Object.isFrozen(geometry) &&
        Object.isFrozen(geometry.points) &&
        Object.isFrozen(geometry.segments[0]) &&
        Object.isFrozen(geometry.bends[0]?.arc),
    ).toBe(true);
    expect(() => (geometry.points as unknown as number[][]).push([0, 0, 0])).toThrow(TypeError);
    expect(() => ((geometry.bends[0]?.arc as unknown as number[][])[0] as number[]).push(1)).toThrow(TypeError);
  });

  it('a branch that leaves a tee and later crosses its host is still a clash; the body at the tee is not', () => {
    let doc = run(withSpec(equipmentDoc(), FULL), [0, 0, 4000], [{ direction: '+X', length: 10000 }]);
    doc = apply(doc, 'route_containment', {
      ...base,
      from: { run: ids(doc)[0], at: 2000 },
      legs: [
        { direction: '+Y', length: 3000 },
        { direction: '+X', length: 4000 },
        { direction: '-Y', length: 6000 },
      ],
    });
    const [hostId, branchId] = ids(doc) as [string, string];
    const pairs = clashes(doc).map((clash) => [clash.a, clash.b].sort().join(' x '));
    expect(pairs).toContain([`${hostId}/seg-0`, `${branchId}/seg-2`].sort().join(' x '));
    expect(pairs.some((pair) => pair.includes(`${hostId}/seg-0`) && pair.includes(`${branchId}/seg-0`))).toBe(false);
  });

  it('refuses to extend a run that belongs to a tier stack', () => {
    const doc = run(withSpec(equipmentDoc(), FIT), [0, 0, 4000], [{ direction: '+X', length: 5000 }], {
      tiers: { count: 2, pitchMm: 400 },
    });
    for (const id of ids(doc))
      expectRefusal(
        doc,
        'route_containment',
        { ...base, from: { run: id, end: 'end' }, legs: [{ direction: '+Y', length: 5000 }] },
        'ELC_TIERS_UNSUPPORTED',
      );
  });

  it('prepending keeps the width of the old first leg: no silent reducer appears', () => {
    const doc = run(withSpec(equipmentDoc(), FULL), [0, 0, 4000], [{ direction: '+X', length: 5000, widthMm: 150 }]);
    const id = ids(doc)[0] as string;
    const extended = apply(doc, 'route_containment', {
      ...base,
      widthMm: undefined,
      from: { run: id, end: 'start' },
      legs: [{ direction: '-Y', length: 3000 }],
    });
    const stored = getElectrical(extended).runs[id] as ContainmentRun;
    expect(stored.widthMm).toBe(150);
    expect(stored.entityIds.some((entity) => entity.includes('/reducer-'))).toBe(false);
  });

  it('converting the second tray of an L alone points at converting the meeting trays together', () => {
    let doc = withSpec(equipmentDoc(), FIT);
    doc = apply(doc, 'add_cable_tray', {
      points: [
        [0, 0, 4000],
        [5000, 0, 4000],
      ],
      width: 300,
      height: 60,
      system: 'power',
    });
    doc = apply(doc, 'add_cable_tray', {
      points: [
        [5000, 0, 4000],
        [5000, 5000, 4000],
      ],
      width: 300,
      height: 60,
      system: 'power',
    });
    const first = apply(doc, 'convert_cable_tray', { specId: 'FULL', elementIds: ['tray-1'], segregation: 'lv_power' });
    const refused = expectRefusal(
      first,
      'convert_cable_tray',
      { specId: 'FULL', elementIds: ['tray-2'], segregation: 'lv_power' },
      'ELC_NO_FITTING',
    );
    expect(refused.summary).toContain('convert in one call');
  });
});
