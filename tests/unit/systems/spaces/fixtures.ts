/** Shared scene of the spaces suites: the SC-S3P-06 equipment (P-201, V-201, TK-201, SK-201). */

import type { CadDocument } from '@core/model/types';
import { createEmptyDocument } from '@core/model/types';
import { apply, data } from '../../../helpers/commandAssertions';

export function equipmentScene(): CadDocument {
  let doc = createEmptyDocument();
  doc = apply(doc, 'add_equipment', { name: 'Pump', mark: 'P-201', location: [2000, 2000], size: [1000, 600, 800], weight: 500 });
  doc = apply(doc, 'add_equipment', {
    name: 'Drum',
    mark: 'V-201',
    location: [6000, 2000],
    size: [1500, 1500, 7000],
    weight: 2000,
    shape: 'vertical_vessel',
  });
  doc = apply(doc, 'add_equipment', { name: 'Tank', mark: 'TK-201', location: [10300, 2000], size: [1000, 1000, 2000], weight: 800 });
  return apply(doc, 'add_equipment', { name: 'Skid', mark: 'SK-201', location: [15000, 2000], size: [1000, 1000, 1000], weight: 400 });
}

export const box = (min: [number, number, number], max: [number, number, number]): { min: number[]; max: number[] } => ({ min, max });

export interface SpaceRow {
  id: string;
  name: string;
  kind: string;
  centre: number[];
  min: number[];
  max: number[];
}

/** Defines a box space and returns the new document and its id. */
export function withSpace(doc: CadDocument, params: Record<string, unknown>): { doc: CadDocument; id: string } {
  const result = data<{ space: SpaceRow }>(doc, 'define_space', params);
  return { doc: apply(doc, 'define_space', params), id: result.space.id };
}

export const tagsOf = (result: { objects: Array<{ tag: string }> }): string[] => result.objects.map((object) => object.tag);
