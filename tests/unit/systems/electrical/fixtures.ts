/** Shared scene of the electrical suites: the SC-S3P-02 equipment, a ladder spec, a conduit spec and helpers to read the slice. */

import type { CadDocument } from '@core/model/types';
import { createEmptyDocument } from '@core/model/types';
import { getElectrical, type ContainmentRun } from '@aec/systems/electrical/model';
import { apply, ok } from '../../../helpers/commandAssertions';

export const LADDER_SPEC = {
  id: 'LADDER-300',
  types: ['ladder', 'tray', 'basket', 'trunking'],
  widthsMm: [150, 300, 450, 600],
  loadingDepthMm: 100,
  heightMm: 100,
  horizontalBendRadiusMm: 300,
  verticalBendRadiusMm: 300,
  fillLimit: 0.4,
  fillLimitSource: 'project design basis (test)',
  status: 'approved',
};

export const CONDUIT_SPEC = {
  id: 'EMT',
  types: ['conduit'],
  conduitSizes: [{ size: '1', innerDiameterMm: 26.645, outerDiameterMm: 33, bendRadiusMm: 150 }],
  horizontalBendRadiusMm: 150,
  verticalBendRadiusMm: 150,
  status: 'approved',
};

export function equipmentDoc(): CadDocument {
  let doc = createEmptyDocument();
  doc = apply(doc, 'add_equipment', { name: 'MCC', mark: 'MCC-1', location: [0, 0], size: [2000, 600, 2200], weight: 900 });
  return apply(doc, 'add_equipment', { name: 'Pump motor', mark: 'PM-101', location: [20000, 15000], size: [800, 400, 600], weight: 300 });
}

export const withSpec = (doc: CadDocument, spec: object = LADDER_SPEC): CadDocument => apply(doc, 'import_containment_spec', { spec });

/** The SC-S3P-02 ladder run: +X 20000 then +Y 15000 at z 4000 from above MCC-1. */
export function trayDoc(): CadDocument {
  return apply(withSpec(equipmentDoc()), 'route_containment', {
    specId: 'LADDER-300',
    type: 'ladder',
    widthMm: 300,
    segregation: 'lv_power',
    from: { point: [0, 0, 4000], direction: [1, 0, 0] },
    legs: [
      { direction: '+X', length: 20000 },
      { direction: '+Y', length: 15000 },
    ],
  });
}

export const cableParams = (tag: string, odMm = 30, bendFactor = 12): Record<string, unknown> => ({
  tag,
  odMm,
  bendFactor,
  segregation: 'lv_power',
  from: { equipment: 'MCC-1', point: [0, 0, 500] },
  to: { equipment: 'PM-101', point: [20000, 15000, 1000] },
});

export const routedDoc = (): CadDocument =>
  apply(apply(trayDoc(), 'import_cable_list', { rows: [cableParams('C-101')] }), 'route_cables', { all: true });

const runIds = (doc: CadDocument): readonly string[] => getElectrical(doc).runOrder;
export const run = (doc: CadDocument, index = 0): ContainmentRun => getElectrical(doc).runs[runIds(doc)[index] as string]!;
interface CheckReport {
  findings: Array<{ code: string; detail: Record<string, number | string> }>;
  counts: { byCode: Record<string, number> };
}
export const check = (doc: CadDocument): CheckReport => ok(doc, 'check_electrical', {}).data as CheckReport;

/** The SC-S3P-02 scene plus a ladder run from the cableway port MCC-1:P1 to the cableway port PM-101:Q1 (fromPortId and toPortId set). */
export function portRunDoc(): CadDocument {
  let doc = trayDoc();
  const port = (equipment: string, mark: string, position: number[], direction: number[]): Record<string, unknown> => ({
    equipment,
    mark,
    discipline: 'cableway',
    location: { position, direction },
  });
  doc = apply(doc, 'add_equipment_port', port('MCC-1', 'P1', [1000, 0, 1500], [1, 0, 0]));
  doc = apply(doc, 'add_equipment_port', port('PM-101', 'Q1', [-400, 0, 1500], [-1, 0, 0]));
  return apply(doc, 'route_containment', {
    specId: 'LADDER-300',
    type: 'ladder',
    widthMm: 300,
    segregation: 'lv_power',
    from: { port: 'MCC-1:P1' },
    legs: [
      { direction: '+X', length: 18600 },
      { direction: '+Y', length: 15000 },
    ],
    to: { port: 'PM-101:Q1' },
  });
}
