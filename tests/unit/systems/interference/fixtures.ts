/** The SC-S3P-08 scene: pump P-301 with a member through it, a member 75 mm beside it and a tray in its maintenance zone. */
import type { CadDocument } from '@core/model/types';
import { createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { apply } from '../../../helpers/commandAssertions';

export interface Scene {
  readonly doc: CadDocument;
  readonly pump: string;
  readonly through: string;
  readonly near: string;
  readonly tray: string;
}

const idOf = (doc: CadDocument, name: string, params: unknown): { doc: CadDocument; id: string } => {
  const result = execute(doc, name, params);
  return { doc: result.document, id: result.affected[0] as string };
};

export function scene(): Scene {
  const pump = idOf(createEmptyDocument(), 'add_equipment', {
    name: 'Pump',
    mark: 'P-301',
    location: [0, 0],
    size: [1000, 600, 800],
    weight: 500,
    clearance: 500,
  });
  const through = idOf(pump.doc, 'add_steel_member', { start: [-2000, 0, 600], end: [2000, 0, 600], profile: 'IPE300' });
  const near = idOf(through.doc, 'add_steel_member', { start: [-2000, 450, 900], end: [2000, 450, 900], profile: 'IPE300' });
  const tray = idOf(near.doc, 'add_cable_tray', {
    points: [
      [-2000, -600, 400],
      [2000, -600, 400],
    ],
    width: 300,
    height: 60,
  });
  return { doc: tray.doc, pump: pump.id, through: through.id, near: near.id, tray: tray.id };
}

export const withAspects = (doc: CadDocument, params: unknown = { clearanceMm: { 'equipment/member': 100 } }): CadDocument =>
  apply(doc, 'set_interference_aspects', params);
