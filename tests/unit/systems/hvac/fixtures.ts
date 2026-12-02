/** Shared scene of the HVAC suites: an AHU with an HVAC port, the SC-S3P-01 galvanised spec and a 12 m supply main (+X, +Y, +Z 4 m legs). */

import type { CadDocument } from '@core/model/types';
import { createEmptyDocument } from '@core/model/types';
import { getHvac, type DuctRun } from '@aec/systems/hvac/model';
import { apply } from '../../../helpers/commandAssertions';

const ROUND_SIZES = [100, 125, 150, 160, 200, 250, 300, 350, 400, 450, 500, 560, 630, 710, 800, 900, 1000];

export const GALV_SPEC = {
  id: 'GALV-LP',
  shapes: ['round', 'rect', 'flat_oval'],
  roundSizesMm: ROUND_SIZES,
  rectWidthsMm: [200, 250, 300, 400, 500, 600, 800, 1000, 1200],
  rectDepthsMm: [150, 200, 250, 300, 400, 500, 600],
  flatOvalSizes: [
    { majorMm: 600, minorMm: 250 },
    { majorMm: 800, minorMm: 300 },
  ],
  gauges: [
    { maxSizeMm: 450, thicknessMm: 0.6, label: '0.6 mm' },
    { maxSizeMm: 1000, thicknessMm: 0.8 },
  ],
  roughnessMm: 0.09,
  aspectRatioMax: 4,
  maxVelocityMs: 8,
  maxVelocitySource: 'project design basis (test)',
  fittings: [
    { type: 'elbow90', shape: 'any', radiusFactor: 1.5, lossCoefficient: 0.22, source: 'project data' },
    { type: 'elbow', shape: 'any', radiusFactor: 1.5, lossCoefficient: 0.15, source: 'project data' },
    { type: 'tee', shape: 'any', lossCoefficient: 0.5, source: 'project data' },
    { type: 'transition', shape: 'any', lossCoefficient: 0.1, source: 'project data' },
  ],
  status: 'approved',
};

export function ahuDoc(): CadDocument {
  let doc = createEmptyDocument();
  doc = apply(doc, 'add_equipment', {
    name: 'Air handling unit',
    mark: 'AHU-101',
    location: [0, 0],
    size: [3000, 1500, 2000],
    weight: 1800,
  });
  doc = apply(doc, 'add_equipment_port', {
    equipment: 'AHU-101',
    mark: 'SA1',
    discipline: 'hvac',
    location: { position: [1500, 0, 1500], direction: [1, 0, 0] },
    shape: 'round',
    diameterMm: 400,
  });
  return apply(doc, 'import_hvac_spec', { spec: GALV_SPEC });
}

export const MAIN_LEGS = [
  { direction: '+X', length: 4000 },
  { direction: '+Y', length: 4000 },
  { direction: '+Z', length: 4000 },
];

/** The 12 m main from AHU-101:SA1 with `size` (default auto). */
export function mainDoc(size: unknown = 'auto', doc: CadDocument = ahuDoc()): CadDocument {
  return apply(doc, 'route_duct', {
    systemId: 'SA-1',
    specId: 'GALV-LP',
    shape: 'round',
    size,
    from: { portId: 'AHU-101:SA1' },
    legs: MAIN_LEGS,
  });
}

export const onlyRun = (doc: CadDocument): DuctRun => {
  const hvac = getHvac(doc);
  return hvac.runs[hvac.runOrder[0] as string] as DuctRun;
};
