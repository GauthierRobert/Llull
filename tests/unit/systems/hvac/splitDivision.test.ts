/** split_duct_run, divide_duct_run, set_duct_elbow_radius (FR-S3P-02 / FR-HVC-03, S3P-HVA-03). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { getHvac } from '@aec/systems/hvac/model';
import { getPenetrations } from '@aec/systems/penetrations/model';
import { getSupports } from '@aec/systems/supports/model';
import { hvacErrors } from '@aec/systems/hvac/validate';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { cs150Document } from '../../plant/piping/rteFixtures';
import { slabDocument } from '../penetrations/fixtures';
import { BEAM_UNDERSIDE, STRUT_CATALOG } from '../supports/trapezeFixtures';
import { GALV_SPEC, ahuDoc, mainDoc, onlyRun } from './fixtures';

interface Split {
  firstRunId: string;
  secondRunId: string;
  atMm: number;
  moved: { components: number; terminals: number; branches: number; trapezeServices: number; provisions: number };
}
interface Takeoff {
  counts: { elbows: number; transitions: number; tees: number };
}

const sized = (): CadDocument => mainDoc({ diameterMm: 400 });
const loaded = (): CadDocument => {
  let doc = sized();
  const main = onlyRun(doc).id;
  doc = apply(doc, 'insert_duct_component', { runId: main, at: { leg: 0, distance: 3000 }, type: 'volume_damper', lossCoefficient: 0.2 });
  doc = apply(doc, 'add_air_terminal', { runId: main, port: 'end', type: 'diffuser', designFlowM3s: 0.4, pressureDropPa: 25 });
  return apply(doc, 'add_air_terminal', {
    runId: main,
    at: { leg: 0, distance: 1000 },
    type: 'diffuser',
    designFlowM3s: 0.3,
    pressureDropPa: 25,
  });
};
const takeoff = (doc: CadDocument): Takeoff => data<Takeoff>(doc, 'hvac_takeoff', {});

describe('split_duct_run', () => {
  it('cuts a run in two, keeps ports, connectivity, totals and moves what is downstream', () => {
    const doc = loaded();
    const main = onlyRun(doc);
    const result = execute(doc, 'split_duct_run', { runId: main.id, atMm: 2000 });
    const { firstRunId, secondRunId, moved } = result.data as Split;
    expect(firstRunId).toBe(main.id);
    expect(moved).toEqual({ components: 1, terminals: 1, branches: 0, trapezeServices: 0, provisions: 0 });
    const hvac = getHvac(result.document);
    const [first, second] = [hvac.runs[firstRunId], hvac.runs[secondRunId]];
    expect(first?.legs).toEqual([{ direction: '+X', length: 2000 }]);
    expect(second?.legs).toEqual([{ direction: '+X', length: 2000 }, ...main.legs.slice(1)]);
    expect(second?.from).toEqual({ kind: 'run', runId: firstRunId, atMm: 2000 });
    expect(second?.start).toEqual([3500, 0, 1500]);
    expect(first?.from).toEqual(main.from);
    expect(Object.values(hvac.components)[0]).toMatchObject({ runId: secondRunId, atMm: 1000 });
    expect(Object.values(hvac.terminals).map((terminal) => [terminal.runId, terminal.atMm])).toEqual([
      [secondRunId, 10000],
      [firstRunId, 1000],
    ]);
    expect(hvac.runOrder).toEqual([firstRunId, secondRunId]);
    expect(result.affected).toEqual(expect.arrayContaining([firstRunId, secondRunId]));
    expect(takeoff(result.document).counts.elbows).toBe(takeoff(doc).counts.elbows);
    expect(takeoff(result.document).counts.transitions).toBe(0);
    expect(hvacErrors(result.document.systems?.hvac)).toEqual([]);
    expect(data<{ findings: unknown[] }>(result.document, 'check_hvac', {}).findings.length).toBe(
      data<{ findings: unknown[] }>(doc, 'check_hvac', {}).findings.length,
    );
  });

  it('is pure and refuses bad cuts without changing the document', () => {
    const doc = loaded();
    const id = onlyRun(doc).id;
    const before = JSON.stringify(doc);
    execute(doc, 'split_duct_run', { runId: id, atMm: 2000 });
    expect(JSON.stringify(doc)).toBe(before);
    expectRefusal(doc, 'split_duct_run', { runId: 'nope', atMm: 100 }, 'HVC_RUN_UNKNOWN');
    expectRefusal(doc, 'split_duct_run', { runId: id, atMm: 99999 }, 'HVC_SPLIT_INVALID');
    expectRefusal(doc, 'split_duct_run', { runId: id, atMm: 4000 }, 'HVC_SPLIT_INVALID');
    expectRefusal(doc, 'split_duct_run', { runId: id, atMm: 4100 }, 'HVC_SPLIT_INVALID');
    expectRefusal(doc, 'split_duct_run', { runId: id, atMm: 1000 }, 'HVC_SPLIT_BLOCKED');
    expectRefusal(doc, 'split_duct_run', { runId: id, atMm: 3100 }, 'HVC_SPLIT_BLOCKED');
    expectRefusal({ ...doc, units: 'm' }, 'split_duct_run', { runId: id, atMm: 2000 }, 'HVC_UNITS_UNSUPPORTED');
  });

  it('refuses a cut on a branch and moves branches downstream; the end port goes to the downstream run', () => {
    let doc = sized();
    const id = onlyRun(doc).id;
    doc = apply(doc, 'route_duct', {
      systemId: 'SA-1',
      specId: 'GALV-LP',
      shape: 'round',
      size: 'auto',
      from: { run: id, atMm: 2000 },
      legs: [{ direction: '-Y', length: 3000 }],
    });
    expectRefusal(doc, 'split_duct_run', { runId: id, atMm: 2000 }, 'HVC_SPLIT_BLOCKED');
    const moved = data<Split>(doc, 'split_duct_run', { runId: id, atMm: 1000 });
    expect(moved.moved.branches).toBe(1);
    const next = apply(doc, 'split_duct_run', { runId: id, atMm: 1000 });
    const branch = getHvac(next).runs[getHvac(next).runOrder.at(-1) as string];
    expect(branch?.from).toEqual({ kind: 'run', runId: moved.secondRunId, atMm: 1000 });
  });
});

describe('split_duct_run keeps what refers to the run by station', () => {
  const supported = (): { doc: CadDocument; duct: string } => {
    let doc = apply(cs150Document(), 'import_hvac_spec', { spec: GALV_SPEC });
    doc = apply(doc, 'route_duct', {
      systemId: 'SA-1',
      specId: 'GALV-LP',
      shape: 'rect',
      size: { widthMm: 400, depthMm: 300 },
      from: { point: [0, 0, 3000], direction: [1, 0, 0] },
      legs: [{ direction: '+X', length: 10000 }],
    });
    doc = apply(doc, 'import_support_catalog', { catalog: STRUT_CATALOG });
    doc = apply(doc, 'add_steel_member', {
      start: [7000, -1000, BEAM_UNDERSIDE + 150],
      end: [7000, 1500, BEAM_UNDERSIDE + 150],
      profile: 'IPE300',
    });
    return { doc, duct: onlyRun(doc).id };
  };

  it('moves the trapeze service downstream of the cut: same supports, same counts, body kept', () => {
    const { doc, duct } = supported();
    const placed = execute(doc, 'place_trapeze', {
      strut: 'P1000',
      spanMm: 900,
      firstOffsetMm: 200,
      services: [{ kind: 'duct', runId: duct, alongMm: 7000 }],
    });
    expect(placed.rejected, placed.summary).toBeUndefined();
    const before = data<{ counts: { total: number } }>(placed.document, 'check_supports', {}).counts;
    const split = execute(placed.document, 'split_duct_run', { runId: duct, atMm: 3000 });
    const { secondRunId, moved } = split.data as Split;
    expect(moved.trapezeServices).toBe(1);
    const trapeze = Object.values(getSupports(split.document).trapezes)[0];
    expect(trapeze?.services[0]).toMatchObject({ runId: secondRunId, alongMm: 4000 });
    expect(data<{ counts: { total: number } }>(split.document, 'check_supports', {}).counts).toEqual(before);
    expect(Object.keys(split.document.entities).some((id) => id.startsWith('htrp-') && id.endsWith('/body'))).toBe(true);
    const upstream = apply(placed.document, 'split_duct_run', { runId: duct, atMm: 8000 });
    expect(Object.values(getSupports(upstream).trapezes)[0]?.services[0]).toMatchObject({ runId: duct, alongMm: 7000 });
  });

  it('re-points the provision of a crossing downstream of the cut to the new run', () => {
    let doc = slabDocument();
    doc = apply(doc, 'import_hvac_spec', { spec: GALV_SPEC });
    doc = apply(doc, 'route_duct', {
      systemId: 'SA-1',
      specId: 'GALV-LP',
      shape: 'round',
      size: { diameterMm: 300 },
      from: { point: [0, 0, 0], direction: [0, 0, 1] },
      legs: [{ direction: '+Z', length: 4000 }],
    });
    const duct = onlyRun(doc).id;
    doc = apply(doc, 'request_provision', { type: 'sleeve', clearanceMm: 25 });
    expect(Object.values(getPenetrations(doc).provisions)[0]?.sourceId).toBe(duct);
    const split = execute(doc, 'split_duct_run', { runId: duct, atMm: 1000 });
    const { secondRunId, moved } = split.data as Split;
    expect(moved.provisions).toBe(1);
    const provision = Object.values(getPenetrations(split.document).provisions)[0];
    expect(provision?.sourceId).toBe(secondRunId);
    expect(provision?.crossingKey.startsWith(`${secondRunId}|`)).toBe(true);
    const kept = apply(doc, 'split_duct_run', { runId: duct, atMm: 3000 });
    expect(Object.values(getPenetrations(kept).provisions)[0]?.sourceId).toBe(duct);
  });
});

describe('split_duct_run with built provisions on a duct that crosses a slab twice', () => {
  it('moves only the downstream provision; both crossings stay provided and the check stays clean', () => {
    let doc = apply(slabDocument(), 'import_hvac_spec', { spec: GALV_SPEC });
    doc = apply(doc, 'route_duct', {
      systemId: 'SA-1',
      specId: 'GALV-LP',
      shape: 'round',
      size: { diameterMm: 300 },
      from: { point: [-600, 0, 0], direction: [0, 0, 1] },
      legs: [
        { direction: '+Z', length: 4000 },
        { direction: '+X', length: 1000 },
        { direction: '-Z', length: 4000 },
      ],
    });
    const duct = onlyRun(doc).id;
    doc = apply(doc, 'request_provision', { type: 'sleeve', clearanceMm: 25 });
    const ids = [...getPenetrations(doc).order];
    doc = apply(doc, 'set_provision_status', { provisionIds: ids, status: 'approved' });
    doc = apply(doc, 'set_provision_status', { provisionIds: ids, status: 'built' });
    const split = execute(doc, 'split_duct_run', { runId: duct, atMm: 6000 });
    const { secondRunId, moved } = split.data as Split;
    expect(moved.provisions).toBe(1);
    expect(Object.values(getPenetrations(split.document).provisions).map((provision) => provision.sourceId)).toEqual([duct, secondRunId]);
    const found = data<{ crossings: Array<{ status: string }> }>(split.document, 'find_penetrations', {}).crossings;
    expect(found.map((crossing) => crossing.status)).toEqual(['provided', 'provided']);
    expect(data<{ counts: { total: number } }>(split.document, 'check_penetrations', {}).counts.total).toBe(0);
  });
});

describe('divide_duct_run', () => {
  it('splits and changes the downstream size with an automatic transition', () => {
    const doc = sized();
    const id = onlyRun(doc).id;
    const result = execute(doc, 'divide_duct_run', { runId: id, atMm: 2000, size: { diameterMm: 300 } });
    const { secondRunId } = result.data as Split;
    expect(getHvac(result.document).runs[secondRunId]?.section).toEqual({ shape: 'round', diameterMm: 300 });
    expect(getHvac(result.document).runs[id]?.section).toEqual({ shape: 'round', diameterMm: 400 });
    expect(takeoff(result.document).counts.transitions).toBe(1);
    expect(data<{ rows: unknown[] }>(result.document, 'hvac_pressure_drop', { systemId: 'SA-1' })).toBeDefined();
  });

  it('changes shape (section stays auto without a size) and spec; refuses without a transition row or unknown input', () => {
    const doc = sized();
    const id = onlyRun(doc).id;
    const rect = apply(doc, 'divide_duct_run', { runId: id, atMm: 2000, shape: 'rect', size: { widthMm: 400, depthMm: 300 } });
    expect(Object.values(getHvac(rect).runs).at(-1)?.shape).toBe('rect');
    const auto = apply(doc, 'divide_duct_run', { runId: id, atMm: 2000, shape: 'rect' });
    expect(getHvac(auto).runs[getHvac(auto).runOrder[1] as string]?.section).toBe('auto');
    const other = apply(doc, 'import_hvac_spec', { spec: { ...GALV_SPEC, id: 'GALV-B' } });
    expect(Object.values(getHvac(apply(other, 'divide_duct_run', { runId: id, atMm: 2000, specId: 'GALV-B' })).runs).at(-1)?.specId).toBe(
      'GALV-B',
    );
    const noTransition = apply(doc, 'import_hvac_spec', {
      spec: { ...GALV_SPEC, id: 'NOTR', fittings: GALV_SPEC.fittings.filter((fitting) => fitting.type !== 'transition') },
      replace: false,
    });
    const bare = apply(
      apply(noTransition, 'route_duct', {
        systemId: 'SB',
        specId: 'NOTR',
        shape: 'round',
        size: { diameterMm: 400 },
        from: { point: [0, 9000, 0] },
        legs: [{ direction: '+X', length: 3000 }],
      }),
      'create_hvac_system',
      { id: 'SC', type: 'supply' },
    );
    const bareId = getHvac(bare).runOrder.at(-1) as string;
    expectRefusal(bare, 'divide_duct_run', { runId: bareId, atMm: 1000, size: { diameterMm: 300 } }, 'HVC_NO_FITTING');
    expectRefusal(doc, 'divide_duct_run', { runId: id, atMm: 2000 }, 'HVC_ROUTE_INVALID');
    expectRefusal(doc, 'divide_duct_run', { runId: id, atMm: 2000, specId: 'nope' }, 'HVC_SPEC_UNKNOWN');
    expectRefusal(doc, 'divide_duct_run', { runId: id, atMm: 2000, size: { diameterMm: 301 } }, 'HVC_SIZE_NOT_IN_SPEC');
    expectRefusal(doc, 'divide_duct_run', { runId: id, atMm: 2000, size: { widthMm: 200 } }, 'HVC_ROUTE_INVALID');
    expectRefusal(doc, 'divide_duct_run', { runId: 'nope', atMm: 2000, shape: 'rect' }, 'HVC_RUN_UNKNOWN');
    expectRefusal(doc, 'divide_duct_run', { runId: id, atMm: 1e-7, shape: 'rect' }, 'HVC_SPLIT_INVALID');
    expectRefusal({ ...doc, units: 'm' }, 'divide_duct_run', { runId: id, atMm: 2000, shape: 'rect' }, 'HVC_UNITS_UNSUPPORTED');
    const before = JSON.stringify(doc);
    execute(doc, 'divide_duct_run', { runId: id, atMm: 2000, shape: 'rect' });
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe('elbow radius option', () => {
  const radii = (doc: CadDocument): number[] =>
    data<{ elbows: Array<{ radiusMm: number }> }>(doc, 'set_duct_elbow_radius', { runId: onlyRun(doc).id, radiusFactor: 1 }).elbows.map(
      (elbow) => elbow.radiusMm,
    );
  const withFactor = (factor: number): CadDocument =>
    apply(ahuDoc(), 'route_duct', {
      systemId: 'SA-1',
      specId: 'GALV-LP',
      shape: 'round',
      size: { diameterMm: 400 },
      from: { portId: 'AHU-101:SA1' },
      legs: [
        { direction: '+X', length: 4000 },
        { direction: '+Y', length: 4000 },
      ],
      elbowRadiusFactor: factor,
    });

  it('route_duct and set_duct_elbow_radius override the spec row; omitted goes back', () => {
    const base = sized();
    const set = execute(base, 'set_duct_elbow_radius', { runId: onlyRun(base).id, radiusFactor: 1 });
    expect((set.data as { elbows: Array<{ radiusMm: number }> }).elbows.map((elbow) => elbow.radiusMm)).toEqual([400, 400]);
    expect(onlyRun(set.document).elbowRadiusFactor).toBe(1);
    expect(set.affected[0]).toBe(onlyRun(base).id);
    const back = apply(set.document, 'set_duct_elbow_radius', { runId: onlyRun(base).id });
    expect(onlyRun(back).elbowRadiusFactor).toBeUndefined();
    expect(hvacErrors(back.systems?.hvac)).toEqual([]);
    expect(onlyRun(withFactor(2)).elbowRadiusFactor).toBe(2);
    expect(radii(withFactor(2))).toEqual([400]);
    expect(
      data<{ elbows: Array<{ radiusMm: number }> }>(withFactor(2), 'set_duct_elbow_radius', {
        runId: onlyRun(withFactor(2)).id,
        radiusFactor: 2.5,
      }).elbows[0]?.radiusMm,
    ).toBe(1000);
  });

  it('refuses unknown runs, radii that do not fit the legs, and is a no-op when unchanged', () => {
    const doc = sized();
    const id = onlyRun(doc).id;
    expectRefusal(doc, 'set_duct_elbow_radius', { runId: 'nope', radiusFactor: 1 }, 'HVC_RUN_UNKNOWN');
    expectRefusal(doc, 'set_duct_elbow_radius', { runId: id, radiusFactor: 10 }, 'HVC_ROUTE_INVALID');
    expectRefusal({ ...doc, units: 'm' }, 'set_duct_elbow_radius', { runId: id, radiusFactor: 1 }, 'HVC_UNITS_UNSUPPORTED');
    const same = execute(doc, 'set_duct_elbow_radius', { runId: id });
    expect(same.affected).toEqual([]);
    expect(same.document).toBe(doc);
    expect(execute(doc, 'set_duct_elbow_radius', { runId: id, radiusFactor: 11 }).summary).toContain('invalid params');
  });
});

describe('split_duct_trunk (Division into 2 or 3 outlets at one point, S3P-HVA-03)', () => {
  interface Trunk {
    trunkRunId: string;
    atMm: number;
    systemId: string;
    specId: string;
    fitting: string;
    outlets: Array<{ runId: string; direction: number[]; shape: string }>;
  }
  const leg = (direction: string, length: number): { direction: string; length: number } => ({ direction, length });

  it('makes three outlets at one station of the trunk with the spec tee, keeping the trunk as it is', () => {
    const doc = sized();
    const trunk = onlyRun(doc).id;
    const before = JSON.stringify(doc);
    const result = execute(doc, 'split_duct_trunk', {
      runId: trunk,
      atMm: 2000,
      outlets: [
        { legs: [leg('+Y', 2000)], size: { diameterMm: 250 } },
        { legs: [leg('-Y', 1500)], size: { diameterMm: 200 } },
        { legs: [leg('+Z', 1000)] },
      ],
    });
    expect(result.rejected, result.summary).toBeUndefined();
    expect(JSON.stringify(doc)).toBe(before);
    const answer = result.data as Trunk;
    expect(answer).toMatchObject({ trunkRunId: trunk, atMm: 2000, systemId: 'SA-1', specId: 'GALV-LP', fitting: 'tee', fittings: 3 });
    expect(answer.outlets.map((outlet) => outlet.direction)).toEqual([
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
    ]);
    expect(result.affected.slice(0, 3)).toEqual(answer.outlets.map((outlet) => outlet.runId));
    const hvac = getHvac(result.document);
    expect(hvac.runOrder).toEqual([trunk, ...answer.outlets.map((outlet) => outlet.runId)]);
    expect(hvac.runs[trunk]).toEqual(onlyRun(doc));
    for (const outlet of answer.outlets) expect(hvac.runs[outlet.runId]?.from).toEqual({ kind: 'run', runId: trunk, atMm: 2000 });
    expect(hvac.runs[answer.outlets[0]?.runId as string]?.section).toEqual({ shape: 'round', diameterMm: 250 });
    expect(hvac.runs[answer.outlets[2]?.runId as string]?.section).toBe('auto');
    expect(hvacErrors(result.document.systems?.hvac)).toEqual([]);
    expect(result.summary).toContain('3 outlet(s)');
    expect(result.summary).toContain('one per outlet');
    expect(takeoff(result.document).counts).toMatchObject({ tees: 3 });
  });

  it('makes two outlets of another shape and is the same as one route_duct per outlet', () => {
    const doc = sized();
    const trunk = onlyRun(doc).id;
    const divided = apply(doc, 'split_duct_trunk', {
      runId: trunk,
      atMm: 1000,
      outlets: [{ legs: [leg('+Y', 1000)], shape: 'rect', size: { widthMm: 300, depthMm: 200 } }, { legs: [leg('-Y', 1000)] }],
    });
    const manual = apply(
      apply(doc, 'route_duct', {
        systemId: 'SA-1',
        specId: 'GALV-LP',
        shape: 'rect',
        size: { widthMm: 300, depthMm: 200 },
        from: { run: trunk, atMm: 1000 },
        legs: [leg('+Y', 1000)],
      }),
      'route_duct',
      { systemId: 'SA-1', specId: 'GALV-LP', shape: 'round', size: 'auto', from: { run: trunk, atMm: 1000 }, legs: [leg('-Y', 1000)] },
    );
    expect(Object.values(getHvac(divided).runs).map((run) => [run.shape, run.section, run.from])).toEqual(
      Object.values(getHvac(manual).runs).map((run) => [run.shape, run.section, run.from]),
    );
  });

  it('refuses a bad trunk, point, outlet set or spec, and is atomic when one outlet fails', () => {
    const doc = sized();
    const trunk = onlyRun(doc).id;
    const two = [{ legs: [leg('+Y', 1000)] }, { legs: [leg('-Y', 1000)] }];
    expectRefusal(doc, 'split_duct_trunk', { runId: 'nope', atMm: 100, outlets: two }, 'HVC_RUN_UNKNOWN');
    expectRefusal({ ...doc, units: 'm' }, 'split_duct_trunk', { runId: trunk, atMm: 2000, outlets: two }, 'HVC_UNITS_UNSUPPORTED');
    expectRefusal(
      doc,
      'split_duct_trunk',
      { runId: trunk, atMm: 2000, outlets: [{ legs: [leg('+Y', 1000)] }, { legs: [leg('+Y', 500)] }] },
      'HVC_ROUTE_INVALID',
    );
    expectRefusal(
      doc,
      'split_duct_trunk',
      { runId: trunk, atMm: 2000, outlets: [{ legs: [leg('+X', 1000)] }, { legs: [leg('-Y', 1000)] }] },
      'HVC_ROUTE_INVALID',
    );
    const sameWay = expectRefusal(
      doc,
      'split_duct_trunk',
      { runId: trunk, atMm: 2000, outlets: [{ legs: [leg('+Y', 1000)] }, { legs: [leg('-X', 1000)] }] },
      'HVC_ROUTE_INVALID',
    );
    expect(sameWay.summary).not.toContain('no-op.; no-op.');
    expect(sameWay.summary.match(/no-op\./g)).toHaveLength(1);
    expectRefusal(doc, 'split_duct_trunk', { runId: trunk, atMm: 3999.9, outlets: two }, 'HVC_ROUTE_INVALID');
    expectRefusal(
      doc,
      'split_duct_trunk',
      { runId: trunk, atMm: 2000, outlets: [{ legs: [leg('+Y', 1000)], size: { diameterMm: 777 } }, ...two.slice(1)] },
      'HVC_SIZE_NOT_IN_SPEC',
    );
    expect(execute(doc, 'split_duct_trunk', { runId: trunk, atMm: 2000, outlets: [two[0]] }).rejected).toBe(true);
    expect(execute(doc, 'split_duct_trunk', { runId: trunk, atMm: 2000, outlets: [...two, ...two] }).rejected).toBe(true);
    const noTee = apply(doc, 'import_hvac_spec', {
      spec: { ...GALV_SPEC, id: 'NO-TEE', fittings: GALV_SPEC.fittings.filter((fitting) => fitting.type !== 'tee') },
    });
    const other = apply(noTee, 'route_duct', {
      systemId: 'SB-1',
      specId: 'NO-TEE',
      shape: 'round',
      size: { diameterMm: 400 },
      from: { point: [0, 9000, 0], direction: [1, 0, 0] },
      legs: [leg('+X', 4000)],
    });
    const otherRun = getHvac(other).runOrder.at(-1) as string;
    expectRefusal(other, 'split_duct_trunk', { runId: otherRun, atMm: 2000, outlets: two }, 'HVC_NO_FITTING');
  });
});
