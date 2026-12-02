/** Equipment params shared by the frame contract tests. */
import type { CadDocument } from '@core/model/types';
import { apply } from '../../../helpers/commandAssertions';
import { cs150Document } from '../../plant/piping/rteFixtures';
import { GALV_SPEC } from '../hvac/fixtures';
import { LADDER_SPEC } from '../electrical/fixtures';
import { bemParams, pumpParams, separatorParams, tankParams } from '../../plant/equipment/equipmentFixtures';

const { orientation: _orientation, ...columnBase } = separatorParams;

export { bemParams, columnBase, pumpParams, separatorParams, tankParams };

export function routeBase(): CadDocument {
  let doc = apply(cs150Document(), 'create_pipeline', { service: 'P', sequence: '1001', spec: 'CS150', dn: 100 });
  doc = apply(doc, 'import_hvac_spec', { spec: GALV_SPEC });
  return apply(doc, 'import_containment_spec', { spec: LADDER_SPEC });
}

const lineIdOf = (doc: CadDocument): string => doc.plant?.piping?.lineOrder.at(-1) as string;

export const pipeCall = (doc: CadDocument): Record<string, unknown> => ({
  lineId: lineIdOf(doc),
  from: { point: [0, 0, 0], direction: [1, 0, 0] },
  legs: [
    { direction: '+X', length: 3000 },
    { direction: '+Y', length: 2000 },
  ],
});
export const ductCall = {
  systemId: 'SA-1',
  specId: 'GALV-LP',
  shape: 'round',
  size: { diameterMm: 300 },
  from: { point: [0, 0, 2600], direction: [1, 0, 0] },
  legs: [
    { direction: '+X', length: 3000 },
    { direction: '+Y', length: 2000 },
  ],
};
export const trayCall = {
  specId: 'LADDER-300',
  type: 'ladder',
  widthMm: 300,
  segregation: 'lv_power',
  from: { point: [0, 0, 4000], direction: [1, 0, 0] },
  legs: [
    { direction: '+X', length: 3000 },
    { direction: '+Y', length: 2000 },
  ],
};
