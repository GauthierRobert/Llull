/** Grating panel -> one prism mesh entity (06 STA M2). */

import type { CadDocument, Entity, Vec2, Vec3 } from '@core/model/types';
import { fromMm } from '@core/model/units';
import { toCounterClockwise } from '@lib/polygon';
import type { BuildingLevel, GratingElement } from '@aec/building/types';
import { meshEntity } from '../../../building/evaluate/entities';
import { prismMesh } from '../../../shared/mesh';
import { gratingHolesFor } from '../../../steel/hostOpenings';
import { findGratingType } from '../grating/gratingTypes';

const GRATING_COLOR = '#8f9aa3';

export function evaluateGrating(doc: CadDocument, grating: GratingElement, level: BuildingLevel): Entity[] {
  const type = findGratingType(grating.gratingType);
  if (type === undefined) return [];
  const depth = fromMm(doc, type.barDepthMm);
  const top = level.elevation + grating.topOffset;
  const holes = gratingHolesFor(doc, grating).map((hole) => toCounterClockwise(hole).reverse());
  const place = ([x, y]: Vec2, side: 0 | 1): Vec3 => [x, y, top - depth + side * depth];
  const mesh = prismMesh(toCounterClockwise(grating.boundary), holes, place) ?? prismMesh(toCounterClockwise(grating.boundary), [], place);
  return mesh === null ? [] : [meshEntity(grating, { part: 'body', label: `Grating ${grating.mark} ${type.name}` }, mesh, GRATING_COLOR)];
}
