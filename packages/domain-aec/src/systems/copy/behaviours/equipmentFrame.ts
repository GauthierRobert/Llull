/**
 * Mirror behaviour of equipment templates (S3P-CPY-02): which local axis of the frame a template can be flipped along, how its stored nozzle locations, service ports and assembly
 * parts are flipped, and the proof that the mirrored equipment really has the reflected ports.
 * @invariant a template that cannot be flipped is named with its reason (never mirrored wrongly); the caller verifies the reflected ports before accepting a mirror
 */

import type { EquipmentElement } from '@aec/building/types';
import type { AssemblyPart, EquipmentTemplate, NozzleLocation, NozzleRecord, PlantEquipmentData } from '@aec/plant/equipment/plantData';
import { flipLocal, type Flip } from '../transform';

export interface FlipPlan {
  /** The local axis to negate; undefined = any (the one that keeps the plan angle smallest). */
  readonly flip?: Flip | undefined;
  /** Why the template cannot be mirrored (a handed or vendor body). */
  readonly reason?: string | undefined;
}

const vertical = (template: EquipmentTemplate): boolean =>
  template.kind === 'tank' || ((template.kind === 'vessel' || template.kind === 'exchanger') && template.orientation === 'vertical');

/** Parts a flip keeps exactly: no rotation, no mesh, no bounds of a rotated part. */
const plainParts = (parts: readonly AssemblyPart[]): boolean =>
  parts.every((part) => part.rotationDeg === undefined && part.mesh === undefined && part.bounds === undefined && part.shape !== 'mesh');

/** How `template` flips: the axis, or the reason it cannot (the handed / vendor case). */
export function flipPlan(template: EquipmentTemplate): FlipPlan {
  switch (template.kind) {
    case 'block':
      return {};
    case 'vessel':
      if (template.platformClips !== undefined && template.platformClips.length > 0)
        return { reason: 'platform clips sit at fixed angles of the shell (a handed layout)' };
      return { flip: vertical(template) ? 'x' : 'y' };
    case 'exchanger':
      return { flip: vertical(template) ? 'x' : 'y' };
    case 'tank':
      return { flip: 'x' };
    case 'pump':
      return { flip: 'y' };
    case 'assembly':
      if (
        template.mesh !== undefined ||
        template.sourceEntityId !== undefined ||
        template.type === 'imported' ||
        template.type === 'designed'
      )
        return { reason: 'a vendor or designed body (imported shape / designed parts) is not symmetric' };
      if (!plainParts(template.parts)) return { reason: 'parts with rotation or a mesh are not mirrored' };
      return {};
    default:
      return { reason: 'unknown template' };
  }
}

const turns = (degrees: number): number => ((degrees % 360) + 360) % 360;

/** The nozzle with its location flipped: free positions and directions along `flip`, an azimuth / orientation reflected. */
export function flipNozzle(nozzle: NozzleRecord, flip: Flip, template: EquipmentTemplate): NozzleRecord {
  const location = nozzle.location;
  if (location.on === 'free')
    return {
      ...nozzle,
      location: { on: 'free', position: flipLocal(location.position, flip), direction: flipLocal(location.direction, flip) },
    };
  // vertical axis: azimuth from +Y clockwise; horizontal axis along x: angle from +Z around the axis, 90 = +Y
  const reflected = vertical(template)
    ? flip === 'x'
      ? -location.orientationDeg
      : 180 - location.orientationDeg
    : flip === 'y'
      ? -location.orientationDeg
      : 180 - location.orientationDeg;
  return { ...nozzle, location: { ...location, orientationDeg: turns(reflected) } as NozzleLocation };
}

/** The plant data of `element` flipped along `flip` (nozzles, assembly parts); the template is otherwise unchanged. */
export function flipPlant(element: EquipmentElement, flip: Flip): PlantEquipmentData | undefined {
  const plant = element.plant;
  if (plant === undefined) return undefined;
  const template: EquipmentTemplate =
    plant.template.kind === 'assembly'
      ? {
          ...plant.template,
          parts: plant.template.parts.map((part) => ({
            ...part,
            center: flipLocal(part.center, flip),
            // a cylinder lying along the flipped axis keeps its size; sizes are unsigned extents
          })),
        }
      : plant.template;
  return { ...plant, template, nozzles: plant.nozzles.map((nozzle) => flipNozzle(nozzle, flip, plant.template)) };
}
