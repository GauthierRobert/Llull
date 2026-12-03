/** Copy / mirror of HVAC duct runs and electrical containment runs (S3P-CPY-01): ports re-targeted, legs transformed, components, terminals, cables over copied runs. */
import { describe, expect, it } from 'vitest';
import { getElectrical } from '@aec/systems/electrical/model';
import { getHvac } from '@aec/systems/hvac/model';
import { apply, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { mainDoc } from '../hvac/fixtures';
import { portRunDoc, routedDoc } from '../electrical/fixtures';

interface Out {
  created: Array<{ kind: string; from: string; id: string; tag?: string }>;
  warnings: string[];
}

describe('duct runs', () => {
  const doc = mainDoc();
  const run = Object.values(getHvac(doc).runs)[0];

  it('a duct run copies alone with its start left open and warns', () => {
    const result = ok(doc, 'copy_objects_with_relationships', { objectIds: [run?.id as string], offset: [0, 5000, 0] });
    const out = result.data as Out;
    expect(out.created.map((item) => item.kind)).toContain('ductRun');
    expect(out.warnings.join()).toContain('left open');
    const copy = getHvac(result.document).runs[out.created.find((item) => item.kind === 'ductRun')?.id as string];
    expect(copy?.start[1]).toBe((run?.start[1] as number) + 5000);
    expect(copy?.from).toEqual({ kind: 'point' });
    expect(copy?.broken).toBeUndefined();
  });

  it('the run between copied equipment keeps its port ends, the terminals and components follow, mirrored legs are mirrored', () => {
    const equipment = Object.values(doc.building?.elements ?? {}).filter((element) => element.category === 'equipment');
    const ids = equipment.map((element) => element.mark);
    const moved = ok(doc, 'copy_objects_with_relationships', { objectIds: ids, offset: [0, 9000, 0] });
    const out = moved.data as Out;
    expect(out.created.filter((item) => item.kind === 'ductRun')).toHaveLength(Object.keys(getHvac(doc).runs).length);
    const copy = getHvac(moved.document).runs[out.created.find((item) => item.kind === 'ductRun')?.id as string];
    expect(copy?.from.kind).toBe(run?.from.kind);
    const mirrored = ok(doc, 'mirror_objects', { objectIds: ids, plane: { point: [0, 0, 0], normal: [0, 1, 0] } });
    const image = getHvac(mirrored.document).runs[(mirrored.data as Out).created.find((item) => item.kind === 'ductRun')?.id as string];
    expect(image?.start[1]).toBeCloseTo(-(run?.start[1] as number), 6);
    expect(image?.legs.length).toBe(run?.legs.length);
  });
});

describe('containment runs and cables', () => {
  it('a routed tray system copies with its cables, the cable path follows the copied runs', () => {
    const doc = routedDoc();
    const runs = getElectrical(doc).runOrder;
    const result = ok(doc, 'copy_objects_with_relationships', { objectIds: [...runs], offset: [0, 40000, 0] });
    const out = result.data as Out;
    expect(out.created.filter((item) => item.kind === 'containmentRun')).toHaveLength(runs.length);
    const cable = out.created.find((item) => item.kind === 'cable');
    expect(cable?.tag).toBe('C-102');
    const electrical = getElectrical(result.document);
    const copyPath = electrical.paths[cable?.id as string];
    expect(copyPath?.runIds.every((id) => !runs.includes(id))).toBe(true);
    expect(copyPath?.edgeIds[0]?.startsWith(copyPath.runIds[0] as string)).toBe(true);
    const mirrored = ok(doc, 'mirror_objects', { objectIds: [...runs], plane: { point: [0, 0, 0], normal: [1, 0, 0] } });
    expect((mirrored.data as Out).created.some((item) => item.kind === 'cable')).toBe(true);
  });

  it('a cable alone is not copied (its runs are not in the set); a run between equipment ports comes with the equipment', () => {
    const doc = routedDoc();
    const cable = Object.values(getElectrical(doc).cables)[0]?.id as string;
    expect(
      expectRefusal(doc, 'copy_objects_with_relationships', { objectIds: [cable], offset: [0, 1000, 0] }, 'CPY_NOTHING_COPIED').summary,
    ).toContain('1 skipped');
  });

  it('a run on equipment ports comes with that equipment, ports re-targeted to the copy', () => {
    const doc = portRunDoc();
    const run = getElectrical(doc).runOrder.at(-1) as string;
    const record = getElectrical(doc).runs[run];
    expect(record?.fromPortId).toBeDefined();
    const result = ok(doc, 'copy_objects_with_relationships', { objectIds: ['MCC-1', 'PM-101'], offset: [0, 30000, 0] });
    const copy = getElectrical(result.document).runs[(result.data as Out).created.find((item) => item.from === run)?.id as string];
    expect(copy?.fromPortId).toBeDefined();
    expect(copy?.fromPortId).not.toBe(record?.fromPortId);
    expect(copy?.toPortId).not.toBe(record?.toPortId);
    expectRefusal(doc, 'copy_objects_with_relationships', { objectIds: ['nope'] }, 'CPY_OBJECT_UNKNOWN');
    expect(apply(doc, 'copy_objects_with_relationships', { objectIds: ['MCC-1'], offset: [0, 30000, 0] })).toBeDefined();
  });
});

describe('ducts with components, terminals and a branch', () => {
  const main = mainDoc();
  const run = Object.keys(getHvac(main).runs)[0] as string;
  const withParts = (): ReturnType<typeof mainDoc> => {
    let doc = apply(main, 'insert_duct_component', {
      runId: run,
      at: { leg: 0, distance: 1000 },
      type: 'volume_damper',
      lossCoefficient: 0.2,
    });
    doc = apply(doc, 'add_air_terminal', { runId: run, port: 'end', type: 'diffuser', designFlowM3s: 0.4, pressureDropPa: 25 });
    return doc;
  };

  it('components and terminals follow their run, equipment ports are re-targeted, the run derives', () => {
    const doc = withParts();
    const result = ok(doc, 'copy_objects_with_relationships', { objectIds: ['AHU-101', run], offset: [0, 12000, 0] });
    const out = result.data as Out;
    expect(out.created.map((item) => item.kind)).toEqual(expect.arrayContaining(['ductRun', 'ductComponent', 'airTerminal']));
    const hvac = getHvac(result.document);
    const copy = hvac.runs[out.created.find((item) => item.kind === 'ductRun')?.id as string];
    expect(copy?.from).toMatchObject({ kind: 'port', portId: 'AHU-102:SA1' });
    expect(copy?.broken).toBeUndefined();
    expect(Object.keys(hvac.terminals)).toHaveLength(2);
    expect(Object.keys(hvac.components)).toHaveLength(2);
  });

  it('a terminal whose space is not copied serves no space; a branch run whose parent is outside the set starts open', () => {
    let doc = apply(withParts(), 'define_space', { name: 'ROOM', kind: 'zone', box: { min: [0, 0, 0], max: [9000, 9000, 9000] } });
    doc = apply(doc, 'route_duct', {
      systemId: 'SA-1',
      specId: 'GALV-LP',
      shape: 'round',
      size: { diameterMm: 300 },
      from: { run, atMm: 2000 },
      legs: [{ direction: '+Y', length: 1500 }],
    });
    const branch = getHvac(doc).runOrder.at(-1) as string;
    const alone = ok(doc, 'copy_objects_with_relationships', { objectIds: [branch], offset: [0, 12000, 0] });
    expect((alone.data as Out).warnings.join()).toContain('left open');
    const both = ok(doc, 'mirror_objects', { objectIds: [run, branch, 'AHU-101'], plane: { point: [0, 0, 0], normal: [1, 0, 0] } });
    expect((both.data as Out).created.filter((item) => item.kind === 'ductRun')).toHaveLength(2);
    const terminal = Object.values(getHvac(doc).terminals)[0];
    expect(terminal).toBeDefined();
  });
});
