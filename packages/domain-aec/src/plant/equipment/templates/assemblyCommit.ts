/** What the envelope-assembly commands share: the common params, the level / tag / placement checks and the commit with the port list. */

import { z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { refuse } from '../model';
import { isVesselIssue } from '../commands/vesselParams';
import {
  commitNewEquipment,
  levelContext,
  locationParam,
  newEquipmentElement,
  placementShape,
  type Placement,
} from '../commands/newEquipment';
import { buildAssembly, type AssemblyInput } from './assemblyKit';

export { isVesselIssue };

/** Params every assembly command takes besides its own: placement of `placementShape` (each command overrides `location` with its own description) and the flange rating / given weight. */
export const assemblyShape = {
  ...placementShape,
  location: locationParam('the middle of the plan bounding box'),
  rating: z
    .string()
    .min(1)
    .optional()
    .describe('Flange rating of the nozzles: CL150, CL300, PN16 ... Default CL150 (reported in defaulted).'),
  weightKg: z
    .number()
    .positive()
    .optional()
    .describe(
      'Weight in kg (vendor data; no generic weight exists). Without it the weight is 0, equipment_weights refuses and check_equipment warns.',
    ),
};

/** The shared params of one assembly command. */
export interface AssemblyParams extends Placement {
  readonly levelId?: string | undefined;
  readonly rating?: string | undefined;
  readonly weightKg?: number | undefined;
}

/** The rating of a command (default CL150, named in `defaulted`). */
export function ratingOf(params: Pick<AssemblyParams, 'rating'>, defaulted: string[]): string {
  if (params.rating !== undefined) return params.rating;
  defaulted.push('rating = CL150');
  return 'CL150';
}

/**
 * Builds the template of `input`, creates the equipment element at the placement of `params` and commits it.
 * @failure level / tag / location / frame problems and nozzle problems -> the coded refusal of `command`
 */
export function commitAssembly(
  doc: CadDocument,
  command: string,
  params: AssemblyParams,
  input: AssemblyInput,
  describe: (summary: { tag: string; weightKg: number }) => string,
  extra: Record<string, unknown>,
): CommandResult {
  const context = levelContext(doc, command, params.levelId);
  if (!context.ok) return context.result;
  const built = buildAssembly(doc, input);
  if (isVesselIssue(built)) return refuse(doc, command, built.code, built.message, [], [built.path]);
  const created = newEquipmentElement(doc, command, context, params, built.template, built.nozzles);
  if (!created.ok) return created.result;
  const { element } = created;
  return commitNewEquipment(
    doc,
    context.building,
    element,
    `${command}: ${describe({ tag: element.mark, weightKg: element.weight })}`,
    { type: built.template.type, parts: built.template.parts.length, defaulted: built.template.defaulted, notes: created.notes, ...extra },
    params.angleConvention ?? 'north_cw',
    created.placed,
  );
}
