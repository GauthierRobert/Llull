/**
 * What a render shows (plant 09 VIS-M4 §4 `visibleEntityIds`): the entities that survive viewpoint visibility, profile `hidden` rules, the
 * section box and the view frustum, plus the render sample budget (`VIS_RENDER_BUDGET`). Pure.
 * @invariant an entity is visible only if every stage keeps it; the section box hides an entity only when its AABB is wholly on the removed side
 */

import type { CadDocument } from '../../model/types';
import type { SectionBox } from '../../model/review';
import { type Bounds, entityBoundsInDoc } from '../../geometry/bounds';
import { decodedTransforms, eachMemberBounds } from '../../geometry/instanceArrays';
import { instanceMemberId } from '../../model/instanceArray';
import { classifyAgainstSection } from '../../geometry/sectionBox';
import { boxInsideAllPlanes } from '../../geometry/renderPlan';
import { frustumPlanes, type FrustumPlane } from '../../geometry/renderPlanCamera';
import { cross3, len3, normalize3, sub3 } from '../../lib/vec3';
import { orderedEntities } from '../entity/entityOps';
import type { Camera } from './camera';
import { supersampleFor } from './rasterScene';

/** Entity ids `data.visibleEntityIds` lists; `visibleEntityCount` always gives the full count. */
export const MAX_LISTED_VISIBLE = 500;
/** Output pixels × supersample² above which a render is refused (`VIS_RENDER_BUDGET`, spec §5.6: 1920 × 1080 × 4 = 8.3 M). */
export const MAX_RENDER_SAMPLES = 16_000_000;

/** Samples the reference raster of a `width` × `height` picture takes (`strip`: a turntable strip, drawn one frame at a time, counts its pixels once). */
export function renderSamples(width: number, height: number, strip = false): number {
  const pixels = width * height;
  return strip ? pixels : pixels * supersampleFor(width, height) ** 2;
}

/**
 * Inward frustum planes of a render camera (orthographic: `orthoHalf` is the half-extent the picture is framed with), or the reason there is none.
 * @failure zero or non-finite direction / up, or up parallel to the direction -> string (never a guessed frustum)
 */
export function renderFrustum(camera: Camera, orthoHalf: number, width: number, height: number): FrustumPlane[] | string {
  const toTarget = sub3(camera.target, camera.position);
  const sideways = cross3(toTarget, camera.up);
  if (![...toTarget, ...camera.up].every(Number.isFinite) || len3(toTarget) < 1e-12 || len3(camera.up) < 1e-12)
    return 'the camera direction or up vector is zero or not finite';
  if (len3(sideways) < 1e-9 * len3(toTarget) * len3(camera.up)) return 'the camera up vector is parallel to its direction';
  const direction = normalize3(toTarget);
  const right = normalize3(sideways);
  const up = cross3(right, direction);
  const base = { eye: camera.position, direction, up, widthPx: width, heightPx: height };
  return frustumPlanes(
    camera.fovDeg === undefined
      ? { ...base, projection: 'orthographic', fovDeg: 0, viewHeight: (orthoHalf * height) / (Math.min(width, height) * 0.45) }
      : { ...base, projection: 'perspective', fovDeg: camera.fovDeg, viewHeight: 0 },
  );
}

/**
 * Ids of the entities in `doc` (document order) kept by the section box and the frustum, then the members of its instance arrays (`<arrayId>#<i>`, table
 * order) that `memberShown` keeps and that pass the same two tests.
 * @invariant `count` is complete; `ids` holds at most `limit` of them (entities first), so a 10^5-member array never builds a 10^5-id list
 * @failure no box and no frustum -> every entity and every shown member
 */
export function entityIdsInView(
  doc: CadDocument,
  box: SectionBox | null,
  frustum: readonly FrustumPlane[] | null,
  memberShown: ((id: string) => boolean) | undefined = undefined,
  limit: number = Infinity,
): { ids: string[]; count: number } {
  const ids: string[] = [];
  let count = 0;
  const keep = (id: string, bounds: () => Bounds): void => {
    if (box !== null || frustum !== null) {
      const found = bounds();
      if (box !== null && classifyAgainstSection(box, found) === 'outside') return;
      if (frustum !== null && !boxInsideAllPlanes(found, frustum)) return;
    }
    count += 1;
    if (ids.length < limit) ids.push(id);
  };
  for (const entity of orderedEntities(doc)) keep(entity.id, () => entityBoundsInDoc(doc, entity));
  for (const array of Object.values(doc.instanceArrays ?? {})) {
    const table = decodedTransforms(array);
    if (table === null) continue;
    eachMemberBounds(doc, array, table, (index, bounds) => {
      const id = instanceMemberId(array.id, index);
      if (memberShown === undefined || memberShown(id)) keep(id, () => bounds);
    });
  }
  return { ids, count };
}
