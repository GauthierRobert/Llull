/** The wall that update_wall produces: parameters, placement (justification, vertical reference, tilt) and mirror about the path. */

import type { Vec2 } from '@core/model/types';
import type { BuildingModel, WallElement } from '@aec/building/types';
import { openingsOf, wallFrame } from '../geometry/wallGeometry';
import { placementElevation, placementUpdate, baseFor, tiltFromNormal, WALL_TILT_MAX_DEG } from './wallPlacement';

export interface WallChange {
  readonly start?: Vec2 | undefined;
  readonly end?: Vec2 | undefined;
  readonly thickness?: number | undefined;
  readonly height?: number | undefined;
  readonly baseOffset?: number | undefined;
  readonly material?: string | undefined;
  readonly levelId?: string | undefined;
  readonly justification?: 'left' | 'center' | 'right' | undefined;
  readonly verticalReference?: 'bottom' | 'middle' | 'top' | undefined;
  readonly tiltDegrees?: number | undefined;
  readonly planeNormal?: ReadonlyArray<number> | undefined;
  readonly mirror?: boolean | undefined;
}

/** The tilt a change asks for: a number (0 = vertical), undefined = unchanged, or the refusal. */
function requestedTilt(wall: WallElement, change: WallChange): number | undefined | string {
  const [start, end] = [change.start ?? wall.start, change.end ?? wall.end];
  if (change.tiltDegrees !== undefined && change.planeNormal !== undefined) return 'give tiltDegrees or planeNormal, not both';
  if (change.tiltDegrees !== undefined)
    return Math.abs(change.tiltDegrees) > WALL_TILT_MAX_DEG ? `tiltDegrees must be within ±${WALL_TILT_MAX_DEG}` : change.tiltDegrees;
  if (change.planeNormal === undefined) return undefined;
  return tiltFromNormal(wallFrame({ start, end }).direction, change.planeNormal);
}

const flippedJustification = (wall: WallElement): 'left' | 'right' | undefined =>
  wall.justification === 'left' ? 'right' : wall.justification === 'right' ? 'left' : undefined;

/**
 * @returns the edited wall (`held`: its centreline moved to keep the placement line; `layersDropped`: a new thickness / material replaced the build-up) or the refusal reason
 * @invariant a vertical reference (middle / top) and the placement line of a left / right wall are held when height, tilt, thickness or justification change and no explicit start / end / baseOffset is given
 */
export function wallAfterUpdate(
  building: BuildingModel,
  wall: WallElement,
  change: WallChange,
): { updated: WallElement; held: boolean; layersDropped: boolean } | string {
  const tilt = requestedTilt(wall, change);
  if (typeof tilt === 'string') return tilt;
  const mirror = change.mirror === true;
  const requested = tilt === undefined ? wall.tilt : tilt === 0 ? undefined : tilt;
  const nextTilt = mirror && tilt === undefined && requested !== undefined ? -requested : requested;
  if (mirror && wall.justification === undefined && wall.layers === undefined)
    return 'mirror needs a build-up or a left / right justification';
  const { layers, ...single } = wall;
  const material = change.material?.trim();
  const keepLayers = (change.thickness === undefined || change.thickness === wall.thickness) && (!material || material === wall.material);
  const shownLayers = mirror && layers !== undefined ? [...layers].reverse() : layers;
  const placed = placementUpdate(wall, {
    start: change.start,
    end: change.end,
    thickness: change.thickness,
    justification: change.justification ?? (mirror ? flippedJustification(wall) : undefined),
  });
  const thickness = change.thickness ?? wall.thickness;
  const height = change.height ?? wall.height;
  const reference =
    change.verticalReference === undefined
      ? wall.verticalReference
      : change.verticalReference === 'bottom'
        ? undefined
        : change.verticalReference;
  if (nextTilt !== undefined && (placed.justification !== undefined || openingsOf(building, wall.id).length > 0))
    return 'a tilted wall has no left / right justification and hosts no doors or windows';
  const baseOffset = baseFor(change.baseOffset ?? placementElevation(wall), reference, height, nextTilt);
  const updated: WallElement = {
    ...single,
    ...(keepLayers && shownLayers !== undefined ? { layers: shownLayers } : {}),
    start: placed.start,
    end: placed.end,
    thickness,
    height,
    baseOffset,
    material: material || wall.material,
    levelId: change.levelId ?? wall.levelId,
  };
  for (const [key, value] of [
    ['justification', placed.justification],
    ['verticalReference', reference],
    ['tilt', nextTilt],
  ] as const) {
    if (value === undefined) delete updated[key];
    else Object.assign(updated, { [key]: value });
  }
  return { updated, held: placed.held, layersDropped: !keepLayers && layers !== undefined };
}
