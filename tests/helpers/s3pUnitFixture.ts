/**
 * One document holding every object kind the gap 12 S3P milestones added (FR-S3P-45 / VC-S3P-42): the SC-S3P-12 unit (pump, drum, routed line, a duct and a tray crossing it) plus a conduit run and a cable,
 * support assemblies, an air cooler (equipment template) and a pump foundation, fireproofing, a slab with a sleeve provision, base plates, a drain tap, a mitred line, pipe markers, a trench, a space and a work package.
 */
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { loadScenarioPlan } from '../unit/plant/parity/planHarness';

const OMITTED = ['todo_list', 'plant_report', 'export_ifc', 'check_clashes', 'run_interference_check'];

export interface UnitFixture {
  readonly doc: CadDocument;
  /** `command: summary` of every extra step that was refused (empty when the fixture is complete). */
  readonly refused: readonly string[];
}

/** The SC-S3P-12 plan without its report steps, then the extra kinds; a refused step is listed in `refused`, never thrown. */
export function buildUnitFixture(): UnitFixture {
  const plan = loadScenarioPlan('sc-s3p-12-unit-all-disciplines.json');
  const base = plan.actions.filter((action) => !OMITTED.includes(action.command));
  let doc: CadDocument = execute(createEmptyDocument(), 'build_project', { actions: base, onError: 'continue' }).document;
  const refused: string[] = [];
  const step = (name: string, params: unknown): Record<string, unknown> => {
    const result = execute(doc, name, params);
    if (result.rejected === true || (result.affected.length === 0 && result.data === undefined)) refused.push(`${name}: ${result.summary}`);
    else doc = result.document;
    return (result.data ?? {}) as Record<string, unknown>;
  };
  step('add_steel_member', { start: [10000, 0, 0], end: [10000, 0, 6000], profile: 'IPE300', role: 'column' });
  step('add_steel_member', { start: [10000, 0, 6000], end: [16000, 0, 6000], profile: 'IPE300' });
  step('add_fireproofing', { memberIds: ['member-2'], type: 'box', thicknessMm: 50 });
  step('add_assembly_connections', {});
  step('add_slab', {
    boundary: [
      [-1000, 0],
      [1000, 0],
      [1000, 2000],
      [-1000, 2000],
    ],
    thickness: 200,
    offset: 2000,
  });
  step('request_provision', { type: 'sleeve', clearanceMm: 25 });
  step('add_equipment_foundation', { equipment: 'P-101', type: 'block', edgeMm: 100, heightMm: 400 });
  step('add_pipe_tap', { on: { runPart: { partId: 'run-8.1/elbow-1' } }, dn: 20, purpose: 'drain', endType: 'SW' });
  step('add_steel_member', { start: [-1500, 500, 3600], end: [1500, 500, 3600], profile: 'IPE300' });
  step('import_support_catalog', {
    catalog: {
      id: 'llull-demo-hs',
      components: [
        { type: 'pipe_clamp', dn: [100], heightMm: 40, ratedLoadN: 6000, source: 'project data' },
        { type: 'rod', diameter: 'M10', ratedLoadN: 3300, source: 'project data' },
        { type: 'beam_clamp', heightMm: 50, ratedLoadN: 5000, source: 'project data' },
      ],
    },
  });
  step('define_support_assembly', {
    id: 'RH-1',
    slots: [
      { role: 'pipe', componentType: 'pipe_clamp' },
      { role: 'connector', componentType: 'rod' },
      { role: 'structure', componentType: 'beam_clamp' },
    ],
    restraint: 'hanger',
  });
  step('place_supports', { line: '100-P-1001-CS150', assemblyId: 'RH-1', at: [{ leg: 1, distance: 500 }] });
  step('create_pipeline', { service: 'P', sequence: '7001', spec: 'CS150', dn: 100 });
  const tie = step('add_tie_in_point', { tag: 'MIT-A', position: [-5000, 8000, 0], direction: [1, 0, 0], dn: 100, endType: 'BW' });
  const lineId = doc.plant?.piping?.lineOrder.at(-1) ?? '';
  step('route_pipe', {
    lineId,
    from: { portId: (tie['tieInId'] ?? tie['id'] ?? doc.plant?.piping?.tieInOrder.at(-1)) as string },
    legs: [
      { direction: '+X', length: 3000 },
      { direction: '+Y', length: 3000 },
    ],
    turn: 'mitre',
    mitreJoints: 3,
    radiusMm: 300,
  });
  step('import_support_catalog', {
    catalog: {
      id: 'llull-demo-sections',
      components: [
        {
          type: 'HEA200',
          heightMm: 190,
          ratedLoadN: 1e6,
          source: 'maker',
          sectionModulusMm3: 389000,
          inertiaMm4: 3.69e7,
          elasticModulusMpa: 210000,
          allowableStressMpa: 160,
          weightKgPerM: 42.3,
        },
      ],
    },
  });
  step('place_designed_support', {
    runId: 'run-8.1',
    alongMm: 3000,
    frame: 'goal_post',
    section: 'HEA200',
    widthMm: 2000,
    base: { kind: 'elevation', elevationMm: 0 },
  });
  step('import_instruments', { rows: [{ tag: 'FT-101', loop: 'L-101', type: 'flow', equipment: 'P-101' }] });
  step('define_space_from_selection', { name: 'SEL-1', kind: 'maintenance', objectIds: ['P-101'], margin: 300 });
  step('define_space_along_path', {
    name: 'ESC-1',
    kind: 'escape',
    polyline: [
      [0, -2000],
      [4000, -2000],
    ],
    width: 1000,
    zMin: 0,
    zMax: 2200,
  });
  step('add_cable_tray', {
    points: [
      [0, 9000, 4000],
      [3000, 9000, 4000],
    ],
    width: 300,
    height: 60,
    system: 'power',
  });
  step('import_containment_spec', {
    spec: {
      id: 'TRAY-300',
      widthsMm: [150, 300],
      loadingDepthMm: 100,
      horizontalBendRadiusMm: 300,
      verticalBendRadiusMm: 300,
      status: 'approved',
      types: ['tray'],
      fillLimit: 0.4,
      fillLimitSource: 'project design basis (test): the tray fill limit is project data',
    },
  });
  step('convert_cable_tray', { specId: 'TRAY-300', all: true, classBySystem: { power: 'lv_power' } });
  step('add_air_cooler', {
    tag: 'E-201',
    location: [0, 12000],
    bays: 2,
    tubeLengthMm: 6000,
    bundleWidthMm: 3000,
    fansPerBay: 1,
    fanDiameterMm: 2500,
    elevationMm: 3000,
    headers: { inletDn: 100, outletDn: 100 },
  });
  step('import_cable_list', {
    rows: [
      {
        tag: 'C-101',
        odMm: 30,
        bendFactor: 12,
        segregation: 'lv_power',
        from: { point: [-2000, 2000, 2400] },
        to: { point: [8000, 2000, 2400] },
      },
    ],
  });
  step('route_cables', { all: true });
  step('place_cable_markers', { all: true });
  step('add_pipe_markers', {});
  step('add_trench', {
    points: [
      [0, 5000],
      [5000, 5000],
    ],
    section: { type: 'rectangular', bottomWidth: 600 },
    startInvert: -900,
    endInvert: -900,
    groundElevation: 0,
  });
  step('define_space', { name: 'AREA-1', kind: 'area', box: { min: [-3000, -3000, 0], max: [9000, 5000, 6000] } });
  step('define_work_package', { id: 'IWP-1', kind: 'iwp', members: { objectIds: ['run-8.1'] } });
  step('add_belt_conveyor', { start: [60000, -20000, 6000], sections: [{ kind: 'straight', lengthMm: 30000 }], beltWidthMm: 1000 });
  step('add_belt_conveyor', {
    start: [91900, -25000, 4000],
    headingDeg: 90,
    sections: [{ kind: 'straight', lengthMm: 20000 }],
    beltWidthMm: 1200,
    mark: 'CV-2',
  });
  step('add_transfer_chute', { from: 'CV-1', to: { conveyor: 'CV-2', alongMm: 5000 } });
  return { doc, refused };
}
