/** split_wall: one straight wall cut into two at a point along its path. */

import type { OpeningElement, WallElement } from '@aec/building/types';
import type { CommandResult } from '@core/commands/types';
import { defineCommand, z } from '@core/commands/schema';
import { noop } from '@core/commands/noop';
import { commitBuilding } from '../evaluate/evaluateElements';
import { wallFrame, openingsOf } from '../geometry/wallGeometry';
import { getBuilding, nextElementId, nextMark, withElement } from '../model';

/**
 * @affects the wall keeps its id and the first part; a new wall (same section, height, build-up, placement, plane) holds the rest; hosted openings follow the part they are in
 * @invariant the two parts are collinear and meet at the split point; the build-up, justification, vertical reference and tilt are copied; an opening centred beyond the split moves to the new wall with its offset re-measured
 * @failure unknown / curved wall, `at` not strictly inside the wall, an opening crossing the split -> no-op
 */
export const splitWall = defineCommand({
  name: 'split_wall',
  description:
    'Split a straight wall in two at a distance along its centerline (Smart 3D Place Wall "split"): the wall keeps its id and the first part, a new wall continues to the original end with the same thickness, height, material, build-up layers, justification, vertical reference and tilt. ' +
    'Doors and windows go with the part they stand in (their offset is re-measured from the new wall start); a split through an opening is refused. The two parts join (coincident ends, collinear).',
  params: z.object({
    wallId: z.string().describe('Straight wall id, e.g. "wall-2".'),
    at: z
      .number()
      .describe(
        'Distance of the split from the wall start along its centerline, in document units; strictly between 0 and the wall length.',
      ),
  }),
  run: (doc, { wallId, at }): CommandResult => {
    const building = getBuilding(doc);
    const wall = building.elements[wallId];
    if (wall?.category !== 'wall') return noop(doc, `split_wall failed: no straight wall '${wallId}'.`);
    const frame = wallFrame(wall);
    if (!(at > 0 && at < frame.length))
      return noop(doc, `split_wall failed: at must be strictly between 0 and the wall length ${frame.length}.`);
    const crossing = openingsOf(building, wallId).find(
      (opening) => opening.offset - opening.width / 2 < at && opening.offset + opening.width / 2 > at,
    );
    if (crossing !== undefined) return noop(doc, `split_wall failed: ${crossing.mark} (${crossing.id}) crosses the split point.`);
    const point: WallElement['start'] = [wall.start[0] + frame.direction[0] * at, wall.start[1] + frame.direction[1] * at];
    const sibling: WallElement = {
      ...wall,
      id: nextElementId(building, 'wall'),
      mark: nextMark(building, 'wall'),
      entityIds: [],
      start: point,
    };
    let next = withElement(withElement(building, { ...wall, end: point }), sibling);
    const moved: OpeningElement[] = openingsOf(building, wallId).filter((opening) => opening.offset > at);
    for (const opening of moved) next = withElement(next, { ...opening, hostId: sibling.id, offset: opening.offset - at });
    return commitBuilding(
      doc,
      next,
      [wallId, sibling.id, ...moved.map((opening) => opening.id)],
      `Split wall ${wall.mark} (${wallId}) at ${at} ${doc.units} from its start: ${wallId} keeps [${wall.start.join(', ')}]→[${point.join(', ')}], new wall ${sibling.mark} (${sibling.id}) runs to [${wall.end.join(', ')}]${moved.length > 0 ? `; ${moved.map((opening) => opening.mark).join(', ')} moved to it` : ''}.`,
      { wallIds: [wallId, sibling.id], point },
    );
  },
});
