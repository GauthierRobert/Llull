import type { RegionEntity, Vec2 } from '../../model/types';
import { type RegionHatch, type RegionHatchPattern } from '../../model/regionHatch';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { codedRejection } from '../noop';
import { replaceEntity } from '../entity/entityOps';
import { isStandardHatchName } from '../../lib/hatchPatterns';
import { isPositiveNumber } from '../../lib/isFiniteNumber';
import {
  angleField,
  defaultAngleFor,
  defaultSpacing,
  describeRegion,
  hatchParamIssue,
  originField,
  patternField,
} from './regionHatchParams';

const COMMAND = 'edit_hatch';

/** The hatch after the edit: the old one with the given fields replaced (a pattern of the other family resets the angle unless given). */
function editedHatch(
  region: RegionEntity,
  pattern: RegionHatchPattern | undefined,
  scale: number | undefined,
  angle: number | undefined,
  origin: Vec2 | undefined,
): RegionHatch {
  const old = region.hatch;
  const next = pattern ?? (old as RegionHatch).pattern;
  const sameFamily = old !== undefined && isStandardHatchName(old.pattern) === isStandardHatchName(next);
  const spacing = (old?.spacing ?? defaultSpacing(region.loops)) * (scale ?? 1);
  const { origin: oldOrigin, ...rest } = old ?? { pattern: next, angle: 0, spacing };
  const moved = origin ?? oldOrigin;
  const shifted = moved !== undefined && (moved[0] !== 0 || moved[1] !== 0);
  return {
    ...rest,
    pattern: next,
    spacing,
    angle: angle ?? (sameFamily ? rest.angle : defaultAngleFor(next)),
    ...(shifted ? { origin: moved } : {}),
  };
}

/**
 * @affects replaces 1 region entity (same id, loops / curves / position unchanged) with its hatch edited: pattern, spacing, angle, origin
 * @invariant only the `hatch` property changes; spacing = old spacing × scale; pattern `none` removes the hatch; a switch between the line patterns
 *   (lines / cross) and the ANSI patterns resets the angle to the new family default unless `angle` is given; origin [0, 0] clears the origin
 * @failure unknown id -> REGION_ENTITY_NOT_FOUND; not a region -> REGION_WRONG_KIND; nothing to change -> REGION_NO_CHANGE; bad scale / angle /
 *   origin, or none combined with other fields -> REGION_BAD_PARAM; scale / angle / origin on an unhatched region without a pattern -> REGION_NO_HATCH
 *   -> no-op, affected:[]
 */
export const editHatch = defineCommand({
  name: 'edit_hatch',
  description:
    'Edit the hatch of an existing region (entity kind "region", made by hatch_region / hatch_at_point) in place, keeping its id and boundary: ' +
    'change the `pattern` (lines, cross, solid, ANSI31..ANSI35, ANSI37, or none to remove the hatch), multiply the line spacing by `scale` (> 0; ' +
    '2 = twice as coarse), set the pattern `angle` in radians (lines / cross: line angle; ANSI patterns: rotation of the pattern) and the pattern ' +
    '`origin` [x, y] in the region plane (shifts where the pattern lines fall; [0, 0] clears it). Give at least one field. Switching between ' +
    'the line patterns (lines / cross) and the ANSI patterns resets the angle to the default of the new family (45° / 0) unless `angle` is given. ' +
    'On a region without a hatch a `pattern` is required and the other fields refine it. Refusals carry a code: REGION_ENTITY_NOT_FOUND, ' +
    'REGION_WRONG_KIND, REGION_NO_CHANGE, REGION_BAD_PARAM, REGION_NO_HATCH.',
  params: z.object({
    id: z.string().describe('Id of the region whose hatch to edit.'),
    pattern: patternField,
    scale: z
      .number()
      .describe('Factor applied to the current spacing (> 0): 2 doubles the distance between pattern lines, 0.5 halves it.')
      .optional(),
    angle: angleField,
    origin: originField,
  }),
  run: (doc, { id, pattern, scale, angle, origin }): CommandResult => {
    const refuse = (code: string, message: string, remediation: string): CommandResult =>
      codedRejection(doc, COMMAND, code, message, remediation, [id]);
    const region = doc.entities[id];
    if (region === undefined)
      return refuse('REGION_ENTITY_NOT_FOUND', `no entity "${id}"`, 'Pass the id of an existing region (hatch_region creates one).');
    if (region.kind !== 'region')
      return refuse(
        'REGION_WRONG_KIND',
        `entity "${id}" is a ${region.kind}, not a region`,
        'Pass a region id; hatch a closed shape with hatch_region first.',
      );
    if (pattern === undefined && scale === undefined && angle === undefined && origin === undefined)
      return refuse('REGION_NO_CHANGE', 'no pattern, scale, angle or origin given', 'Give at least one field to change.');
    const issue = hatchParamIssue(angle, undefined, origin);
    if (issue !== null || (scale !== undefined && !isPositiveNumber(scale)))
      return refuse(
        'REGION_BAD_PARAM',
        issue ?? `scale must be > 0 (got ${String(scale)})`,
        'Give scale > 0, a finite angle (radians) and origin [x, y].',
      );
    if (pattern === 'none' && region.hatch === undefined)
      return refuse('REGION_NO_CHANGE', `region "${id}" has no hatch to remove`, 'Nothing to do; give a pattern to hatch it.');
    if (pattern === 'none') {
      if (scale !== undefined || angle !== undefined || origin !== undefined)
        return refuse(
          'REGION_BAD_PARAM',
          'pattern none removes the hatch; scale, angle and origin do not apply',
          'Give only pattern none, or drop it.',
        );
      const edited: RegionEntity = { ...region };
      delete edited.hatch;
      return {
        document: replaceEntity(doc, edited),
        summary: `edit_hatch: removed the hatch of "${id}" — ${describeRegion(edited, doc.displayPrecision, `${doc.units}²`)}`,
        affected: [id],
      };
    }
    if (region.hatch === undefined && pattern === undefined)
      return refuse(
        'REGION_NO_HATCH',
        `region "${id}" has no hatch to refine`,
        'Give a pattern (lines, cross, solid, ANSI31, ...) to hatch it.',
      );
    const edited: RegionEntity = { ...region, hatch: editedHatch(region, pattern, scale, angle, origin) };
    return {
      document: replaceEntity(doc, edited),
      summary: `edit_hatch: ${describeRegion(edited, doc.displayPrecision, `${doc.units}²`)}`,
      affected: [id],
    };
  },
});
