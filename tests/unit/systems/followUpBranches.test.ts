/** Outcomes of the S3P-FU2 features on their less common paths: grid export names, relative anchors, markers, splits, equipment zones, spaces, designed supports. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getBuilding } from '@aec/building/model';
import type { EquipmentElement } from '@aec/building/types';
import { getElectrical } from '@aec/systems/electrical/model';
import { getHvac } from '@aec/systems/hvac/model';
import { ductGeometry } from '@aec/systems/hvac/route/geometry';
import { moveDownstreamReferences } from '@aec/systems/hvac/route/splitReferences';
import { getSpaces } from '@aec/systems/spaces/model';
import { getSupports } from '@aec/systems/supports/model';
import { resolvePoint, resolvePointList } from '@aec/systems/coordinates/relativeEntry';
import { zoneHits } from '@aec/systems/interference/zones';
import { apply, data, expectRefusal } from '../../helpers/commandAssertions';
import { cs150Document } from '../plant/piping/rteFixtures';
import { separatorParams } from '../plant/equipment/equipmentFixtures';
import { FEED_PUMP, runSteps } from '../plant/pid/authoringFixtures';
import { ahuDoc, mainDoc, onlyRun } from './hvac/fixtures';
import { equipmentDoc, portRunDoc, cableParams } from './electrical/fixtures';
import { STRUT_CATALOG, straightLine } from './supports/trapezeFixtures';

describe('grid export names and relative anchors', () => {
  it('exports planes and radial grids with and without systems, labels and formula-looking names', () => {
    let doc = apply(createEmptyDocument(), 'define_coordinate_system', { name: '-ODD', origin: [0, 0, 0], rotationDegCcw: 0 });
    doc = apply(doc, 'add_elevation_plane', { name: '+P', elevationMm: 100, system: '-ODD' });
    doc = apply(doc, 'add_radial_grid', { name: 'R', centre: [0, 0], anglesDeg: [0, 90], radiiMm: [10] });
    const csv = data<{ files: Array<{ content: string }> }>(doc, 'export_grid', {}).files[0]?.content as string;
    expect(csv).toContain("'+P");
    expect(csv).toContain("'-ODD");
    const back = apply(
      apply(createEmptyDocument(), 'define_coordinate_system', { name: '-ODD', origin: [0, 0, 0], rotationDegCcw: 0 }),
      'import_grid',
      { csv },
    );
    expect(Object.values(back.systems?.coordinates?.planes ?? {})[0]).toMatchObject({ name: '+P', elevationMm: 100 });
  });

  it('resolves a port anchor, a previous point in a list and refuses malformed relative points', () => {
    const doc = ahuDoc();
    const port = resolvePoint(doc, undefined, { relativeTo: { port: 'AHU-101:SA1' }, offset: [10, 20] });
    expect(port).toHaveProperty('point');
    expect(resolvePoint(doc, undefined, { relativeTo: { port: 'AHU-101:NOPE' } })).toHaveProperty('error');
    expect(resolvePoint(doc, undefined, { relativeTo: { object: 'AHU-101', previous: true } as never })).toHaveProperty('error');
    expect(resolvePoint(doc, undefined, { relativeTo: { gridPoint: { grid: 'NOPE', radiusMm: 1 } } })).toHaveProperty('error');
    const list = resolvePointList(doc, undefined, [[0, 0, 0], { relativeTo: { previous: true }, offset: [5, 5] }, [9, 9, 9]]);
    expect(list).toEqual({
      points: [
        [0, 0, 0],
        [5, 5, 0],
        [9, 9, 9],
      ],
    });
    expect(resolvePointList(doc, 'NOFRAME', [{ relativeTo: { previous: true } }])).toHaveProperty('error');
    const two = resolvePointList(doc, undefined, [[1, 1], { relativeTo: { previous: true }, offset: [1, 1, 1] }], 2);
    expect(two).toEqual({
      points: [
        [1, 1],
        [2, 2],
      ],
    });
    expect(resolvePoint(doc, undefined, [3, 4])).toEqual({ point: [3, 4] });
  });
});

describe('cable markers on other paths', () => {
  const routed = (): CadDocument =>
    apply(apply(portRunDoc(), 'import_cable_list', { rows: [cableParams('C-1')] }), 'route_cables', { all: true });

  it('places entry markers and interval markers, schedules a selection, removes them and survives a re-route', () => {
    const doc = apply(routed(), 'place_cable_markers', { all: true, atEnds: false, atTrayEntries: true, intervalMm: 10000 });
    const rows = data<{ rows: Array<{ kind: string; run: string | null }>; counts: { total: number } }>(doc, 'marker_schedule', {
      cableIds: ['C-1'],
    });
    expect(rows.rows.some((row) => row.kind === 'tray_entry' && row.run !== null)).toBe(true);
    expect(rows.rows.every((row) => row.kind !== 'end')).toBe(true);
    const again = apply(doc, 'route_cables', { all: true });
    expect(getElectrical(again).markerOrder).toEqual(getElectrical(doc).markerOrder);
    expect(data<{ counts: { total: number } }>(again, 'marker_schedule', { all: true }).counts.total).toBe(rows.counts.total);
    const removed = execute(again, 'remove_cable_markers', { cableIds: ['C-1'] });
    expect(removed.affected.length).toBe(rows.counts.total);
    expect(data<{ rows: unknown[] }>(removed.document, 'marker_schedule', {}).rows).toEqual([]);
  });
});

describe('split and zone reads on other paths', () => {
  it('moves a provision of a later leg and leaves non-duct provisions, refuses unresolvable halves', () => {
    const doc = mainDoc({ diameterMm: 400 });
    const id = onlyRun(doc).id;
    const stale = {
      ...doc,
      systems: {
        ...doc.systems,
        penetrations: {
          version: 1,
          order: ['p1', 'p2'],
          provisions: {
            p1: {
              id: 'p1',
              type: 'sleeve',
              status: 'requested',
              sourceId: id,
              hostId: 'h',
              serviceKind: 'duct',
              crossingKey: `${id}|h|1`,
              clearanceMm: 25,
              point: [4000, 3500, 1500],
              axis: [0, 1, 0],
              uAxis: [1, 0, 0],
              shape: 'round',
              sizeMm: [400, 400],
              sleeveLengthMm: 200,
            },
            p2: {
              id: 'p2',
              type: 'sleeve',
              status: 'requested',
              sourceId: id,
              hostId: 'h',
              serviceKind: 'pipe',
              crossingKey: 'x',
              clearanceMm: 25,
              point: [4000, 3500, 1500],
              axis: [0, 1, 0],
              uAxis: [1, 0, 0],
              shape: 'round',
              sizeMm: [400, 400],
              sleeveLengthMm: 200,
            },
          },
        },
      },
    } as unknown as CadDocument;
    const spec = getHvac(doc).specs[onlyRun(doc).specId];
    const geometry = ductGeometry(onlyRun(doc), spec as never);
    if (!geometry.ok) throw new Error('geometry');
    const result = moveDownstreamReferences(stale, id, 'duct-new', 1000, geometry);
    const moved = result.document.systems?.penetrations?.provisions as Record<string, { sourceId: string; crossingKey: string }>;
    expect(result.provisions).toBe(1);
    expect(moved['p1']).toMatchObject({ sourceId: 'duct-new', crossingKey: `${id}|h|1` });
    expect(moved['p2']?.sourceId).toBe(id);
    const withTerminal = apply(doc, 'add_air_terminal', {
      runId: id,
      port: 'end',
      type: 'diffuser',
      designFlowM3s: 0.4,
      pressureDropPa: 25,
    });
    expectRefusal(withTerminal, 'split_duct_run', { runId: id, atMm: 4000 }, 'HVC_SPLIT_INVALID');
    const hvac = getHvac(withTerminal);
    expect(hvac.runOrder).toHaveLength(1);
  });

  it('zoneHits restricted to a focus set keeps only its pairs', () => {
    const doc = apply(equipmentDoc(), 'add_cable_tray', {
      points: [
        [200, 0, 500],
        [-200, 0, 500],
      ],
      width: 200,
      height: 100,
    });
    const equipment = Object.values(getBuilding(doc).elements).find(
      (element): element is EquipmentElement => element.category === 'equipment',
    ) as EquipmentElement;
    const all = zoneHits(doc, 5);
    expect(all.length).toBeGreaterThan(0);
    expect(zoneHits(doc, 5, new Set([equipment.id])).length).toBe(all.filter((hit) => hit.pair.includes(equipment.id)).length);
    expect(zoneHits(doc, 5, new Set(['nothing']))).toEqual([]);
  });
});

describe('spaces created from selections and paths', () => {
  it('checks hazard, parent and duplicate names, and attaches a parent', () => {
    const doc = apply(equipmentDoc(), 'define_space', {
      name: 'AREA',
      kind: 'area',
      box: { min: [-5000, -5000, 0], max: [30000, 20000, 5000] },
    });
    const child = apply(doc, 'define_space_from_selection', {
      name: 'KO',
      kind: 'keep_out',
      objectIds: ['MCC-1'],
      parentId: 'AREA',
      margin: 50,
    });
    expect(Object.values(getSpaces(child).spaces).find((space) => space.name === 'KO')?.parentId).toBeDefined();
    const hazard = { zone: 1, gasGroup: 'IIB', tClass: 'T3' };
    const gas = apply(doc, 'define_space_along_path', {
      name: 'GAS',
      kind: 'hazardous',
      hazard,
      polyline: [
        [0, 0],
        [1000, 0],
      ],
      width: 500,
      zMin: 0,
      zMax: 500,
    });
    expect(Object.values(getSpaces(gas).spaces).find((space) => space.name === 'GAS')?.hazard).toEqual(hazard);
    expectRefusal(
      doc,
      'define_space_along_path',
      {
        name: 'AREA',
        kind: 'area',
        polyline: [
          [0, 0],
          [1, 0],
        ],
        width: 1,
        zMin: 0,
        zMax: 1,
      },
      'SPC_NAME_DUPLICATE',
    );
    expectRefusal(doc, 'define_space_from_selection', { name: 'H', kind: 'hazardous', objectIds: ['MCC-1'] }, 'SPC_HAZARD_MISSING');
    expectRefusal(
      doc,
      'define_space_along_path',
      {
        name: 'X',
        kind: 'escape',
        hazard,
        polyline: [
          [0, 0],
          [1, 0],
        ],
        width: 1,
        zMin: 0,
        zMax: 1,
      },
      'SPC_HAZARD_MISSING',
    );
    expectRefusal(
      doc,
      'define_space_from_selection',
      { name: 'X', kind: 'area', objectIds: ['MCC-1'], parentId: 'NOPE' },
      'SPC_PARENT_UNKNOWN',
    );
  });
});

describe('designed supports on other paths', () => {
  const HEA = {
    type: 'HEA200',
    heightMm: 190,
    ratedLoadN: 1e6,
    source: 'm',
    sectionModulusMm3: 389000,
    inertiaMm4: 3.69e7,
    elasticModulusMpa: 210000,
    allowableMomentNm: 30000,
    weightKgPerM: 42,
  };
  const scene = (): { doc: CadDocument; runId: string } => {
    const line = straightLine(cs150Document(), '1001', 0);
    return {
      doc: apply(line.doc, 'import_support_catalog', { catalog: { ...STRUT_CATALOG, components: [...STRUT_CATALOG.components, HEA] } }),
      runId: line.runId,
    };
  };
  const base = { kind: 'elevation', elevationMm: 0 };

  it('uses a permissible moment, a right-hand cantilever and a T post with a negative eccentricity; refuses a vertical leg and a missing base', () => {
    const { doc, runId } = scene();
    const common = { runId, alongMm: 5000, section: 'HEA200', base };
    const right = data<{ support: { utilisation: number; members: Array<{ lengthMm: number }> } }>(doc, 'place_designed_support', {
      ...common,
      frame: 'cantilever',
      armMm: 400,
      side: 'right',
    });
    expect(right.support.utilisation).toBeGreaterThan(0);
    const tee = apply(doc, 'place_designed_support', { ...common, frame: 't_post', widthMm: 1000, eccentricityMm: -200 });
    expect(getSupports(tee).designedOrder).toHaveLength(1);
    const sheet = data<{ sheets: Array<{ content: string }> }>(tee, 'export_support_drawing', { format: 'svg' });
    expect(sheet.sheets[0]?.content).toContain('T_POST');
    expectRefusal(
      doc,
      'place_designed_support',
      { ...common, frame: 'goal_post', widthMm: 1000, base: { kind: 'plane', plane: 'NOPE' } },
      'HSP_REFERENCE_UNKNOWN',
    );
    expectRefusal(doc, 'place_designed_support', { ...common, runId: 'nope', frame: 'goal_post', widthMm: 1000 }, 'HSP_LINE_UNKNOWN');
  });
});

describe('designed supports without section data and with broken records', () => {
  const BARE = { type: 'BARE', ratedLoadN: 1, source: 'x' };
  const scene = (): { doc: CadDocument; runId: string } => {
    const line = straightLine(cs150Document(), '1001', 0);
    return { doc: apply(line.doc, 'import_support_catalog', { catalog: { id: 'bare', components: [BARE] } }), runId: line.runId };
  };
  const place = (doc: CadDocument, runId: string): CadDocument =>
    apply(doc, 'place_designed_support', {
      runId,
      alongMm: 5000,
      frame: 'goal_post',
      widthMm: 1500,
      section: 'BARE',
      base: { kind: 'elevation', elevationMm: 0 },
    });

  it('reports what the section row lacks, draws without a stress, and reports a record missing its size or section', () => {
    const { doc, runId } = scene();
    const placed = place(doc, runId);
    const missing = data<{ findings: Array<{ code: string; detail: { missing?: string[] } }> }>(placed, 'check_supports', {}).findings.find(
      (finding) => finding.code === 'HSP_DESIGNED_SECTION_MISSING',
    );
    expect(missing?.detail.missing).toEqual([
      'sectionModulusMm3',
      'allowableStressMpa or allowableMomentNm',
      'elasticModulusMpa and inertiaMm4',
    ]);
    const loads = data<{ designed: Array<Record<string, unknown>> }>(placed, 'support_loads', { source: 'weight', contents: 'empty' });
    expect(loads.designed[0]).not.toHaveProperty('stressMpa');
    expect(
      data<{ sheets: Array<{ content: string }> }>(placed, 'export_support_drawing', { format: 'svg' }).sheets[0]?.content,
    ).not.toContain(' S ');
    const slice = getSupports(placed);
    const id = slice.designedOrder[0] as string;
    const edit = (change: Record<string, unknown>): CadDocument =>
      ({
        ...placed,
        systems: { ...placed.systems, supports: { ...slice, designed: { [id]: { ...slice.designed[id], ...change } } } },
      }) as CadDocument;
    const codes = (candidate: CadDocument): string[] =>
      data<{ findings: Array<{ code: string }> }>(candidate, 'check_supports', {}).findings.map((finding) => finding.code);
    expect(codes(edit({ widthMm: undefined }))).toContain('HSP_DESIGNED_GEOMETRY');
    expect(codes(edit({ frame: 'cantilever', widthMm: undefined }))).toContain('HSP_DESIGNED_GEOMETRY');
    expect(codes(edit({ section: 'GONE' }))).toContain('HSP_DESIGNED_SECTION');
    expect(codes(edit({ frame: 't_post', eccentricityMm: 9000 }))).toContain('HSP_DESIGNED_GEOMETRY');
  });
});

describe('duct splits at the run end and relative starts', () => {
  it('refuses a cut at the end and keeps the document', () => {
    const doc = mainDoc({ diameterMm: 400 });
    expectRefusal(doc, 'split_duct_run', { runId: onlyRun(doc).id, atMm: 12000 }, 'HVC_SPLIT_INVALID');
  });
});

describe('relative anchors without boxes, by tie-in and with frames', () => {
  it('anchors on a grid axis (placement point), a tie-in port and a previous point read in a rotated frame', () => {
    let doc = apply(cs150Document(), 'add_grid_line', { start: [1000, 2000], end: [5000, 2000], label: 'G1' });
    const axisId = Object.values(getBuilding(doc).elements).find((element) => element.category === 'grid')?.id as string;
    expect(resolvePoint(doc, undefined, { relativeTo: { object: axisId }, offset: [0, 0, 0] })).toEqual({ point: [1000, 2000, 0] });
    doc = apply(doc, 'add_tie_in_point', { tag: 'TI-1', position: [10, 20, 30], direction: [1, 0, 0], dn: 100, endType: 'BW' });
    const tieId = doc.plant?.piping?.tieInOrder[0] as string;
    const tie = resolvePoint(doc, undefined, { relativeTo: { port: tieId }, offset: [1, 2, 3] });
    expect(tie).toEqual({ point: [11, 22, 33] });
    doc = apply(doc, 'define_coordinate_system', { name: 'S90', origin: [0, 0, 0], rotationDegCcw: 90 });
    const list = resolvePointList(doc, 'S90', [[1, 0, 0], { relativeTo: { previous: true }, offset: [0, 5, 0] }]);
    const second = (list as { points: number[][] }).points[1] as number[];
    expect(second[0]).toBeCloseTo(1);
    expect(second[1]).toBeCloseTo(5);
    expect(second[2]).toBeCloseTo(0);
  });
});

describe('update_from_pid design data of vessels in other units and without design', () => {
  it('converts kPa and psi design pressures and adds a temperature to a vessel without design data', () => {
    const FEED = runSteps(FEED_PUMP).doc;
    for (const [unit, value, expected] of [
      ['kPa', 600, 6],
      ['psi', 100, 6.89476],
    ] as const) {
      let doc = apply(FEED, 'add_vessel', { ...separatorParams, tag: 'T-101', design: { pressure: { value, unit }, temperatureC: 150 } });
      doc = apply(doc, 'update_pid_item', { item: 'T-101', set: { attributes: { DesignPressure: { value: 9, unit: 'barg' } } } });
      const answer = data<{ changes: Array<{ changes: Array<{ field: string; from: number }> }> }>(doc, 'update_from_pid', {
        scope: 'equipment',
      });
      expect(answer.changes[0]?.changes[0]?.from).toBeCloseTo(expected, 4);
    }
    const bare = apply(FEED, 'add_vessel', { ...separatorParams, tag: 'T-101', design: undefined });
    const withBoth = apply(bare, 'update_pid_item', {
      item: 'T-101',
      set: { attributes: { DesignPressure: { value: 6, unit: 'barg' }, DesignTemperature: { value: 80, unit: 'degC' } } },
    });
    const answer = data<{ changes: Array<{ changes: Array<{ field: string; from: unknown }> }> }>(withBoth, 'update_from_pid', {
      scope: 'equipment',
    });
    expect(answer.changes[0]?.changes.map((change) => [change.field, change.from])).toEqual([
      ['designPressureBarG', null],
      ['designTempC', null],
    ]);
    const insulation = apply(FEED, 'update_pid_item', {
      item: '100-P-1001-A1',
      set: { attributes: { InsulationType: { value: 5, unit: 'mm' } } },
    });
    expect(data<{ changes: unknown[] }>(insulation, 'update_from_pid', {}).changes).toEqual([]);
  });
});

describe('reference correlation and update on other paths', () => {
  const withCable = (): CadDocument =>
    apply(equipmentDoc(), 'import_cable_list', { rows: [{ ...cableParams('C-1'), type: 'XLPE 3x95', kgPerM: 4 }, cableParams('C-2')] });

  it('correlates instruments without equipment, a model without instruments, and updates cables that already carry a type and mass', () => {
    let doc = apply(withCable(), 'import_instruments', { rows: [{ tag: 'PT-1' }] });
    doc = apply(doc, 'import_electrical_reference', { kind: 'instruments', csv: 'tag,equipment,loop\nPT-1,PM-101,L-1\n' });
    const rows = data<{ rows: Array<{ status: string; fields: Array<{ field: string; model: string | null }> }> }>(
      doc,
      'correlate_electrical',
      { kind: 'instruments' },
    ).rows;
    expect(rows[0]?.fields.find((field) => field.field === 'equipment')?.model).toBeNull();
    const none = apply(withCable(), 'import_electrical_reference', { kind: 'instruments', csv: 'tag,loop\nPT-9,L-1\n' });
    expect(
      data<{ counts: { missing_in_model: number } }>(none, 'correlate_electrical', { kind: 'instruments' }).counts.missing_in_model,
    ).toBe(1);
    const cables = apply(withCable(), 'import_electrical_reference', {
      kind: 'cables',
      csv: 'tag,type,kgPerM,od\nC-1,XLPE 3x120,5,40\nC-2,PVC,1,20\n',
    });
    const result = execute(cables, 'update_from_electrical_reference', { kind: 'cables', fields: ['type', 'kgPerM', 'odMm'] });
    expect(result.data).toMatchObject({
      applied: [
        { tag: 'C-1', fields: ['type', 'odMm', 'kgPerM'] },
        { tag: 'C-2', fields: ['type', 'odMm', 'kgPerM'] },
      ],
    });
    const slice = getElectrical(result.document);
    expect(Object.values(slice.cables).map((cable) => [cable.type, cable.kgPerM, cable.odMm])).toEqual([
      ['XLPE 3x120', 5, 40],
      ['PVC', 1, 20],
    ]);
    const instruments = apply(withCable(), 'import_instruments', { rows: [{ tag: 'PT-1', equipment: 'PM-101' }] });
    const moved = apply(instruments, 'import_electrical_reference', { kind: 'instruments', csv: 'tag,equipment\nPT-1,GHOST\n' });
    expect(execute(moved, 'update_from_electrical_reference', { kind: 'instruments', fields: ['equipment'] }).data).toMatchObject({
      skipped: [{ reason: 'no equipment "GHOST"' }],
    });
    const cable = apply(instruments, 'import_electrical_reference', { kind: 'instruments', csv: 'tag,cable\nPT-1,C-2\n' });
    expect(execute(cable, 'update_from_electrical_reference', { kind: 'instruments', fields: ['cable'] }).data).toMatchObject({
      skipped: [{ reason: 'the instrument has no cable side to move' }],
    });
    const ghostCable = apply(instruments, 'import_electrical_reference', { kind: 'instruments', csv: 'tag,cable\nPT-1,NOPE\n' });
    expect(execute(ghostCable, 'update_from_electrical_reference', { kind: 'instruments', fields: ['cable'] }).data).toMatchObject({
      skipped: [{ reason: 'no cable "NOPE"' }],
    });
  });

  it('refuses moving an instrument onto a cable whose end is on other equipment', () => {
    let doc = apply(withCable(), 'import_instruments', { rows: [{ tag: 'PT-1', equipment: 'PM-101', cable: 'C-1', side: 'to' }] });
    doc = apply(doc, 'import_cable_list', { rows: [{ ...cableParams('C-3'), to: { equipment: 'MCC-1', point: [0, 0, 500] } }] });
    doc = apply(doc, 'import_electrical_reference', { kind: 'instruments', csv: 'tag,cable\nPT-1,C-3\n' });
    const result = execute(doc, 'update_from_electrical_reference', { kind: 'instruments', fields: ['cable'] });
    expect(result.data).toMatchObject({ applied: [], skipped: [{ field: 'cable', reason: expect.stringContaining('C-3 to') }] });
  });
});

describe('equipment zones and splits of special runs', () => {
  it('zone hits order the pair by id for trays and pipes, and are empty without equipment', () => {
    expect(zoneHits(createEmptyDocument(), 5)).toEqual([]);
    let doc = apply(equipmentDoc(), 'add_pipe_run', {
      points: [
        [100, 0, 500],
        [-100, 0, 500],
      ],
      dn: 100,
      line: 'L-1',
    });
    doc = apply(doc, 'add_cable_tray', {
      points: [
        [200, 100, 500],
        [-200, 100, 500],
      ],
      width: 200,
      height: 100,
    });
    const hits = zoneHits(doc, 5);
    expect(hits.every((hit) => hit.pair[0] <= hit.pair[1])).toBe(true);
    expect(hits.length).toBeGreaterThanOrEqual(1);
  });

  it('splits a run with its elbow radius factor and refuses one whose spec is gone', () => {
    const doc = mainDoc({ diameterMm: 400 });
    const id = onlyRun(doc).id;
    const factor = apply(doc, 'set_duct_elbow_radius', { runId: id, radiusFactor: 1 });
    const split = execute(factor, 'split_duct_run', { runId: id, atMm: 2000 });
    const second = getHvac(split.document).runs[(split.data as { secondRunId: string }).secondRunId];
    expect(second?.elbowRadiusFactor).toBe(1);
    const gone = { ...doc, systems: { ...doc.systems, hvac: { ...getHvac(doc), specs: {}, specOrder: [] } } } as CadDocument;
    expectRefusal(gone, 'split_duct_run', { runId: id, atMm: 2000 }, 'HVC_SPEC_UNKNOWN');
  });
});

describe('cable markers on a document with several cables', () => {
  it('places markers on a selection, schedules by selection and removes nothing for an unmarked cable', () => {
    const doc = apply(apply(portRunDoc(), 'import_cable_list', { rows: [cableParams('C-1'), cableParams('C-2')] }), 'route_cables', {
      all: true,
    });
    const marked = apply(doc, 'place_cable_markers', { cableIds: ['C-1'] });
    const slice = getElectrical(marked);
    expect(Object.keys(slice.markerSpecs ?? {})).toHaveLength(1);
    expect(data<{ rows: unknown[] }>(marked, 'marker_schedule', { cableIds: ['C-2'] }).rows).toEqual([]);
    const none = execute(marked, 'remove_cable_markers', { cableIds: ['C-2'] });
    expect(none.affected).toEqual([]);
    expect(none.document).toBe(marked);
    const both = apply(marked, 'place_cable_markers', { all: true, atEnds: true });
    expect(getElectrical(both).markerOrder).toHaveLength(4);
  });
});

describe('last branches of exports, marker limits and zones', () => {
  it('exports a plane whose system is gone with an empty system cell', () => {
    let doc = apply(createEmptyDocument(), 'define_coordinate_system', { name: 'S1', origin: [0, 0, 0], rotationDegCcw: 0 });
    doc = apply(doc, 'add_elevation_plane', { name: 'P', elevationMm: 5, system: 'S1' });
    const slice = doc.systems?.coordinates as unknown as Record<string, unknown>;
    const gone = { ...doc, systems: { ...doc.systems, coordinates: { ...slice, systems: {}, systemOrder: [] } } } as unknown as CadDocument;
    const csv = data<{ files: Array<{ content: string }> }>(gone, 'export_grid', {}).files[0]?.content as string;
    expect(csv).toContain('plane,P,,,,,,5,');
  });

  it('refuses markers beyond the cap and names six unrouted cables without listing them all', () => {
    const base = apply(portRunDoc(), 'import_cable_list', { rows: [cableParams('C-1')] });
    const routed = apply(base, 'route_cables', { all: true });
    const slice = getElectrical(routed);
    const id = Object.keys(slice.paths)[0] as string;
    const path = slice.paths[id] as unknown as { points: number[][] };
    const long = {
      ...routed,
      systems: {
        ...routed.systems,
        electrical: {
          ...slice,
          paths: {
            [id]: {
              ...path,
              points: [
                [0, 0, 0],
                [1e9, 0, 0],
              ],
            },
          },
        },
      },
    } as unknown as CadDocument;
    expectRefusal(long, 'place_cable_markers', { all: true, intervalMm: 100 }, 'ELC_MARKER_INVALID');
    const many = apply(portRunDoc(), 'import_cable_list', { rows: Array.from({ length: 6 }, (_, index) => cableParams(`U-${index}`)) });
    expect(expectRefusal(many, 'place_cable_markers', { all: true }, 'ELC_CABLE_UNROUTED').summary).toContain('...');
  });

  it('orders the pair of a duct in an equipment clearance zone by id', () => {
    const doc = apply(ahuDoc(), 'route_duct', {
      systemId: 'SA-9',
      specId: 'GALV-LP',
      shape: 'round',
      size: { diameterMm: 300 },
      from: { point: [-500, 1500, 1000], direction: [1, 0, 0] },
      legs: [{ direction: '+X', length: 2000 }],
    });
    const hits = zoneHits(doc, 5);
    expect(hits.some((hit) => hit.pair[0].startsWith('duct-'))).toBe(true);
  });
});
