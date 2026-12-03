/** The scene of the work-package suites: a routed pump-to-vessel line, steel and concrete, a routed cable on a tray and a sized duct, in one mm document. */

import type { CadDocument } from '@core/model/types';
import { apply, data } from '../../../helpers/commandAssertions';
import { routedPumpToVessel } from '../../plant/piping/rteFixtures';
import { cableParams, withSpec } from '../electrical/fixtures';
import { GALV_SPEC, MAIN_LEGS } from '../hvac/fixtures';

const SQUARE = [
  [0, 0],
  [4000, 0],
  [4000, 3000],
  [0, 3000],
];

export interface Scene {
  readonly doc: CadDocument;
  readonly line: string;
  readonly runId: string;
  readonly beamIds: readonly string[];
  readonly slabId: string;
  readonly wallId: string;
  readonly cableId: string;
  readonly ductId: string;
}

const elementIds = (doc: CadDocument, category: string): string[] =>
  Object.values(doc.building?.elements ?? {})
    .filter((element) => element.category === category)
    .map((element) => element.id);

/** Pipe line + 2 steel members + a concrete slab and wall + a routed cable on a ladder + a sized round duct. */
export function scene(): Scene {
  const piped = routedPumpToVessel();
  let doc = piped.doc;
  doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 4000], end: [6000, 0, 4000] });
  doc = apply(doc, 'add_steel_member', { profile: 'HEA200', start: [0, 0, 0], end: [0, 0, 4000], role: 'column' });
  doc = apply(doc, 'add_slab', { boundary: SQUARE, thickness: 200, offset: 2000 });
  doc = apply(doc, 'draw_walls', {
    points: [
      [0, 5000],
      [5000, 5000],
    ],
    height: 3000,
    thickness: 200,
  });
  doc = apply(doc, 'add_equipment', { name: 'MCC', mark: 'MCC-1', location: [30000, 0], size: [2000, 600, 2200], weight: 900 });
  doc = apply(doc, 'add_equipment', { name: 'Pump motor', mark: 'PM-101', location: [50000, 15000], size: [800, 400, 600], weight: 300 });
  doc = withSpec(doc);
  doc = apply(doc, 'route_containment', {
    specId: 'LADDER-300',
    type: 'ladder',
    widthMm: 300,
    segregation: 'lv_power',
    from: { point: [30000, 0, 4000], direction: [1, 0, 0] },
    legs: [
      { direction: '+X', length: 20000 },
      { direction: '+Y', length: 15000 },
    ],
  });
  doc = apply(doc, 'import_cable_list', {
    rows: [
      {
        ...cableParams('C-101'),
        from: { equipment: 'MCC-1', point: [30000, 0, 500] },
        to: { equipment: 'PM-101', point: [50000, 15000, 1000] },
      },
    ],
  });
  doc = apply(doc, 'route_cables', { all: true });
  doc = apply(doc, 'add_equipment', { name: 'AHU', mark: 'AHU-101', location: [0, 40000], size: [3000, 1500, 2000], weight: 1800 });
  doc = apply(doc, 'add_equipment_port', {
    equipment: 'AHU-101',
    mark: 'SA1',
    discipline: 'hvac',
    location: { position: [1500, 40000, 1500], direction: [1, 0, 0] },
    shape: 'round',
    diameterMm: 400,
  });
  doc = apply(doc, 'import_hvac_spec', { spec: GALV_SPEC });
  doc = apply(doc, 'route_duct', {
    systemId: 'SA-1',
    specId: 'GALV-LP',
    shape: 'round',
    size: { diameterMm: 400 },
    from: { portId: 'AHU-101:SA1' },
    legs: MAIN_LEGS,
  });
  return {
    doc,
    line: piped.line,
    runId: piped.runId,
    beamIds: elementIds(doc, 'member'),
    slabId: elementIds(doc, 'slab')[0] as string,
    wallId: elementIds(doc, 'wall')[0] as string,
    cableId: Object.keys(doc.systems?.electrical?.cables ?? {})[0] as string,
    ductId: Object.keys(doc.systems?.hvac?.runs ?? {})[0] as string,
  };
}

export interface ReportData {
  packages: Array<{ id: string; kind: string; objectCount: number; quantities: Record<string, number>; objectIds?: string[] }>;
  installable: { count: number; byKind: Record<string, number>; total: Record<string, number> };
  partition: { iwpSum: Record<string, number>; documentTotal: Record<string, number>; equal: boolean; iwps: number };
  findings: Array<{ code: string; objectIds: string[]; packageIds: string[]; message: string }>;
  counts: Record<string, number>;
}

export const report = (doc: CadDocument, params: Record<string, unknown> = {}): ReportData =>
  data<ReportData>(doc, 'work_package_report', params);

/** The scene with a work breakdown: a work area, a work package and two installation packages that partition every installable object but the cable. */
export function constructionSeedDocument(): CadDocument {
  const made = scene();
  let doc = apply(made.doc, 'define_work_package', { id: 'CWA-1', kind: 'cwa', name: 'Unit 100' });
  doc = apply(doc, 'define_work_package', { id: 'CWP-1', kind: 'cwp', parentId: 'CWA-1' });
  doc = apply(doc, 'define_work_package', {
    id: 'IWP-A',
    kind: 'iwp',
    parentId: 'CWP-1',
    members: { systems: [made.line], objectIds: [...made.beamIds, made.slabId] },
  });
  doc = apply(doc, 'define_work_package', {
    id: 'IWP-B',
    kind: 'iwp',
    parentId: 'CWP-1',
    members: { objectIds: [made.wallId, made.ductId] },
  });
  doc = apply(doc, 'define_space', { name: 'S'.repeat(180), kind: 'area', box: { min: [-1000, -1000, -1000], max: [8000, 8000, 8000] } });
  doc = apply(doc, 'generate_work_packages', { by: 'space', prefix: 'GEN', withHierarchy: false });
  return apply(doc, 'set_installation_progress', { objectIds: [made.wallId, made.ductId], installed: true });
}
