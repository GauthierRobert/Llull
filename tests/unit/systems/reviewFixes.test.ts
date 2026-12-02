/** Review round of S3P-M4..M6: prototype-key references, loops and ranges on load, derived support bodies, port drift, sizing swallowing items, index path, velocity reference, IFC enums, tributary spans, catalogue heights, attaching an existing space. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { getHvac } from '@aec/systems/hvac/model';
import { hvacErrors } from '@aec/systems/hvac/validate';
import { getSupports } from '@aec/systems/supports/model';
import { supportsErrors } from '@aec/systems/supports/validate';
import { getSpaces } from '@aec/systems/spaces/model';
import { spacesErrors } from '@aec/systems/spaces/validate';
import { apply, data, expectRefusal } from '../../helpers/commandAssertions';
import { GALV_SPEC, ahuDoc, mainDoc, onlyRun } from './hvac/fixtures';
import { HANGERS, placed, supportScene } from './supports/fixtures';

const terminated = (size: unknown = { diameterMm: 400 }): ReturnType<typeof mainDoc> => {
  const doc = mainDoc(size);
  return apply(doc, 'add_air_terminal', { runId: onlyRun(doc).id, port: 'end', type: 'diffuser', designFlowM3s: 1, pressureDropPa: 20 });
};

describe('load validation', () => {
  it('rejects prototype-key references, run loops, items beyond the run end and air outside the command ranges', () => {
    const good = getHvac(terminated());
    const [id] = good.runOrder as [string];
    const run = good.runs[id] as (typeof good.runs)[string];
    expect(hvacErrors({ ...good, runs: { [id]: { ...run, specId: 'constructor' } } }).join()).toContain('spec constructor does not exist');
    const second = { ...run, id: 'duct-x', from: { kind: 'run', runId: id, atMm: 100 }, entityIds: [] };
    const looped = {
      ...good,
      runs: { [id]: { ...run, from: { kind: 'run', runId: 'duct-x', atMm: 100 } }, 'duct-x': second },
      runOrder: [id, 'duct-x'],
    };
    expect(hvacErrors(looped).join()).toContain('loop');
    const [terminalId] = good.terminalOrder as [string];
    expect(hvacErrors({ ...good, terminals: { [terminalId]: { ...good.terminals[terminalId], atMm: 999999 } } }).join()).toContain(
      'beyond the end',
    );
    expect(
      hvacErrors({ ...good, systems: { 'SA-1': { id: 'SA-1', name: 'SA-1', type: 'supply', air: { altitudeM: 50000 } } } }),
    ).not.toEqual([]);
    const supports = getSupports(apply(supportScene(), 'place_supports', HANGERS));
    const [supportId] = supports.supportOrder as [string];
    expect(
      supportsErrors({
        ...supports,
        supports: { ...supports.supports, [supportId]: { ...supports.supports[supportId], assemblyId: 'constructor' } },
      }),
    ).toEqual([`systems.supports.supports.${supportId}.assemblyId: assembly constructor does not exist`]);
    const spaces = getSpaces(
      apply(apply(ahuDoc(), 'define_space', { name: 'A', kind: 'zone', box: { min: [0, 0, 0], max: [1, 1, 1] } }), 'define_space', {
        name: 'B',
        kind: 'zone',
        box: { min: [0, 0, 0], max: [1, 1, 1] },
      }),
    );
    const [a, b] = spaces.spaceOrder as [string, string];
    const cyclic = { ...spaces, spaces: { [a]: { ...spaces.spaces[a], parentId: b }, [b]: { ...spaces.spaces[b], parentId: a } } };
    expect(spacesErrors(cyclic).join()).toContain('own ancestor');
  });

  it('commands refuse prototype keys as ids (registry CMD_RESERVED_ID)', () => {
    expectRefusal(
      ahuDoc(),
      'route_duct',
      {
        systemId: 'SA-1',
        specId: 'constructor',
        shape: 'round',
        size: 'auto',
        from: { portId: 'AHU-101:SA1' },
        legs: [{ direction: '+X', length: 1000 }],
      },
      'CMD_RESERVED_ID',
    );
    expectRefusal(supportScene(), 'place_supports', { ...HANGERS, assemblyId: 'toString' }, 'CMD_RESERVED_ID');
    expectRefusal(terminated(), 'size_ducts', { systemId: 'constructor', method: 'velocity', maxVelocityMs: 5 }, 'CMD_RESERVED_ID');
  });
});

describe('derived support bodies', () => {
  it('a support body cannot be deleted directly', () => {
    const doc = apply(supportScene(), 'place_supports', HANGERS);
    const body = `${placed(doc)[0]?.id as string}/body`;
    const result = execute(doc, 'delete_entities', { ids: [body] });
    expect(result.document.entities[body]).toEqual(doc.entities[body]);
  });
});

describe('HVAC review fixes', () => {
  it('a duct left behind by a moved unit is an open end', () => {
    const moved = apply(terminated(), 'move_building_element', { elementIds: ['equipment-1'], delta: [5000, 5000] });
    expect(data<{ counts: { byCode: Record<string, number> } }>(moved, 'check_hvac', {}).counts.byCode['HVC_OPEN_END']).toBe(1);
  });

  it('sizing refuses to swallow a side terminal placed next to a corner while the run was auto', () => {
    let doc = mainDoc();
    doc = apply(doc, 'add_air_terminal', {
      runId: onlyRun(doc).id,
      at: { leg: 1, distance: 100 },
      type: 'grille',
      designFlowM3s: 0.5,
      pressureDropPa: 10,
    });
    doc = apply(doc, 'add_air_terminal', { runId: onlyRun(doc).id, port: 'end', type: 'grille', designFlowM3s: 0.5, pressureDropPa: 10 });
    const refused = expectRefusal(doc, 'size_ducts', { systemId: 'SA-1', method: 'equal_friction', targetPaPerM: 1 }, 'HVC_ROUTE_INVALID');
    expect(refused.summary).toContain('inside an elbow');
  });

  it('no index path while a path has an unknown loss; the largest known path is reported', () => {
    const doc = mainDoc({ diameterMm: 400 });
    const open = apply(doc, 'add_air_terminal', { runId: onlyRun(doc).id, port: 'end', type: 'diffuser', designFlowM3s: 1 });
    const result = data<{ criticalPath: unknown; largestKnownPath: { complete: boolean }; paths: Array<{ balancingPa: unknown }> }>(
      open,
      'hvac_pressure_drop',
      { systemId: 'SA-1' },
    );
    expect(result.criticalPath).toBeNull();
    expect(result.largestKnownPath.complete).toBe(false);
    expect(result.paths[0]?.balancingPa).toBeNull();
  });

  it('a tee row referred to the branch velocity uses the branch duct; a side terminal on it has an unknown take-off loss', () => {
    const spec = {
      ...GALV_SPEC,
      fittings: GALV_SPEC.fittings.map((row) => (row.type === 'tee' ? { ...row, velocityReference: 'branch' } : row)),
    };
    const base = (specOverride: object): ReturnType<typeof mainDoc> => {
      let doc = mainDoc({ diameterMm: 400 }, apply(ahuDoc(), 'import_hvac_spec', { spec: specOverride, replace: true }));
      const main = onlyRun(doc).id;
      doc = apply(doc, 'add_air_terminal', { runId: main, port: 'end', type: 'diffuser', designFlowM3s: 0.8, pressureDropPa: 0 });
      doc = apply(doc, 'route_duct', {
        systemId: 'SA-1',
        specId: 'GALV-LP',
        shape: 'round',
        size: { diameterMm: 200 },
        from: { run: main, atMm: 2000 },
        legs: [{ direction: '-Y', length: 2000 }],
      });
      return apply(doc, 'add_air_terminal', {
        runId: getHvac(doc).runOrder[1],
        port: 'end',
        type: 'grille',
        designFlowM3s: 0.2,
        pressureDropPa: 0,
      });
    };
    const fitting = (doc: ReturnType<typeof mainDoc>): number =>
      data<{ paths: Array<{ fittingPa: number }> }>(doc, 'hvac_pressure_drop', { systemId: 'SA-1' }).paths[1]?.fittingPa as number;
    const upstream = fitting(base(GALV_SPEC));
    const branch = fitting(base(spec));
    const pv = (flow: number, d: number): number => 0.5 * 1.204 * (flow / ((Math.PI * d * d) / 4)) ** 2;
    expect(upstream).toBeCloseTo(0.5 * pv(1, 0.4), 6);
    expect(branch).toBeCloseTo(0.5 * pv(0.2, 0.2), 6);
    const doc = apply(base(spec), 'add_air_terminal', {
      runId: getHvac(base(spec)).runOrder[0],
      at: { leg: 2, distance: 2000 },
      type: 'grille',
      designFlowM3s: 0.1,
      pressureDropPa: 0,
    });
    expect(data<{ counts: { byCode: Record<string, number> } }>(doc, 'check_hvac', {}).counts.byCode['HVC_LOSS_UNKNOWN']).toBe(1);
  });

  it('IFC: a VAV is VARIABLEFLOWPRESSUREINDEPENDANT, a silencer follows the duct shape', () => {
    let doc = mainDoc({ diameterMm: 400 });
    doc = apply(doc, 'insert_duct_component', { runId: onlyRun(doc).id, at: { leg: 0, distance: 1000 }, type: 'vav', lossCoefficient: 1 });
    doc = apply(doc, 'insert_duct_component', {
      runId: onlyRun(doc).id,
      at: { leg: 0, distance: 2500 },
      type: 'silencer',
      lossCoefficient: 1,
    });
    doc = apply(doc, 'insert_duct_component', { runId: onlyRun(doc).id, at: { leg: 1, distance: 2000 }, type: 'coil', lossCoefficient: 1 });
    const ifc = (execute(doc, 'export_ifc', {}).data as { ifc: string }).ifc;
    expect(ifc).toContain('.VARIABLEFLOWPRESSUREINDEPENDANT.');
    expect(ifc).toMatch(/IFCDUCTSILENCER\(.*\.ROUND\.\)/);
    expect(ifc).toMatch(/IFCCOIL\(.*\.USERDEFINED\.\)/);
  });
});

describe('support review fixes', () => {
  it('spans skip supports that no longer resolve', () => {
    const doc = apply(apply(supportScene(), 'place_supports', HANGERS), 'delete_building_element', { elementIds: ['member-2'] });
    const rows = data<{ supports: Array<{ mark: string; spanM?: number }> }>(doc, 'support_loads', {
      source: 'weight',
      contents: 'water',
    }).supports;
    expect(rows.map((row) => row.spanM)).toEqual([6, undefined, 8.6]);
  });

  it('a pipe or structure part without a build height is refused', () => {
    const doc = supportScene(12, (actions) => {
      const catalog = actions[11]?.params?.['catalog'] as { components: Array<Record<string, unknown>> };
      delete catalog.components[0]?.['heightMm'];
    });
    const refused = expectRefusal(doc, 'place_supports', HANGERS, 'HSP_NO_COMPONENT_FOR_SIZE');
    expect(refused.summary).toContain('gives no heightMm');
  });
});

describe('attach an existing space', () => {
  it('keeps the space where it stands and refuses a prism', () => {
    let doc = apply(ahuDoc(), 'define_space', { name: 'M', kind: 'maintenance', box: { min: [2000, -500, 0], max: [3000, 500, 1000] } });
    const before = data<{ space: { min: number[]; max: number[] } }>(doc, 'space_contents', { spaceId: 'M' }).space;
    doc = apply(doc, 'attach_space', { objectId: 'AHU-101', spaceId: 'M' });
    const after = data<{ space: { min: number[]; max: number[] } }>(doc, 'space_contents', { spaceId: 'M' }).space;
    expect(after.min).toEqual(before.min);
    expect(after.max).toEqual(before.max);
    const prism = apply(ahuDoc(), 'define_space', {
      name: 'P',
      kind: 'zone',
      prism: {
        polygon: [
          [0, 0],
          [1000, 0],
          [0, 1000],
        ],
        zMin: 0,
        zMax: 100,
      },
    });
    expectRefusal(prism, 'attach_space', { objectId: 'AHU-101', spaceId: 'P' }, 'SPC_ATTACH_INVALID');
    expectRefusal(ahuDoc(), 'attach_space', { objectId: 'AHU-101', kind: 'maintenance', size: [1, 1, 1] }, 'SPC_ATTACH_INVALID');
  });
});
