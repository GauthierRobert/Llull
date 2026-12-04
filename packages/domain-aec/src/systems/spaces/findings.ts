/** Findings of the space checks: keep-free / escape violations and Ex ratings of equipment in hazardous areas (IEC 60079-10-1 gas / 60079-10-2 dust classification, IEC 60079-14 selection). */

import type { CadDocument } from '@core/model/types';
import {
  DUST_GROUPS,
  GAS_GROUPS,
  KEEP_FREE_KINDS,
  T_CLASSES,
  getSpaces,
  isDustHazard,
  spacesOf,
  type ExRating,
  type Hazard,
  type Space,
} from './model';
import { atmosphereOf, bestReach, eplName, requiredRank } from './protection';
import { objectIsMember, spaceObjects, type SpaceObject } from './objects';
import { volumeOf, type Volume } from './volume';

export interface SpaceFinding {
  readonly code: 'SPC_KEEP_OUT_VIOLATED' | 'SPC_ESCAPE_OBSTRUCTED' | 'SPC_HOST_MISSING' | 'SPC_HAZARD_RATING';
  readonly severity: 'error' | 'warning';
  readonly spaceId: string;
  readonly objectIds: readonly string[];
  readonly message: string;
}

/** Objects that overlap `volume` with positive volume; the host of an attached space is excluded unless `withHost` (a hazardous zone around its own source still needs the source rated). */
function intruders(space: Space, volume: Volume, objects: readonly SpaceObject[], withHost = false): SpaceObject[] {
  return objects.filter((object) => (withHost || object.id !== space.attachedTo?.objectId) && objectIsMember(volume, object, 'overlap'));
}

const hostIds = (space: Space): string[] => (space.attachedTo === undefined ? [] : [space.attachedTo.objectId]);

/**
 * Keep-out / maintenance / operation / lifting spaces entered by an object, escape spaces obstructed, attached spaces whose host is gone.
 * @invariant an attached space never reports its own host; one finding per (space, object); order = space definition order, then object tag
 */
export function spaceFindings(doc: CadDocument): SpaceFinding[] {
  const spaces = spacesOf(getSpaces(doc));
  const objects = spaceObjects(doc);
  const findings: SpaceFinding[] = [];
  for (const space of spaces) {
    const volume = volumeOf(doc, space);
    if (volume === null) {
      findings.push({
        code: 'SPC_HOST_MISSING',
        severity: 'warning',
        spaceId: space.id,
        objectIds: hostIds(space),
        message: `${space.kind} space ${space.name} is attached to ${space.attachedTo?.objectId ?? '?'}, which no longer exists`,
      });
      continue;
    }
    const escape = space.kind === 'escape';
    if (!escape && !KEEP_FREE_KINDS.has(space.kind)) continue;
    for (const object of intruders(space, volume, objects))
      findings.push({
        code: escape ? 'SPC_ESCAPE_OBSTRUCTED' : 'SPC_KEEP_OUT_VIOLATED',
        severity: 'error',
        spaceId: space.id,
        objectIds: [object.id, ...hostIds(space)],
        message: `${object.tag} (${object.id}) ${escape ? 'obstructs escape space' : 'is inside the keep-free space'} ${space.name}`,
      });
  }
  return findings;
}

/** Why `rating` does not cover `hazard`, or an empty list (IEC 60079-14: the EPL of the zone, a better level is fine; gas: IIC covers IIB covers IIA, T-class number >= the required one; dust: IIIC covers IIIB covers IIIA, surface temperature <= the allowed one; types of protection must reach the zone's level). */
export function ratingShortfalls(hazard: Hazard, rating: ExRating | undefined): string[] {
  if (rating === undefined) return ['no Ex rating (set_ex_rating)'];
  const atmosphere = atmosphereOf(hazard);
  const required = requiredRank(hazard);
  const epl = eplName(atmosphere, required);
  const reasons: string[] = [];
  if (isDustHazard(hazard)) {
    if (rating.dustGroup === undefined || rating.maxSurfaceTempC === undefined)
      return [`no dust rating (set_ex_rating dustGroup and maxSurfaceTempC) for dust zone ${hazard.zone}`];
    if (DUST_GROUPS.indexOf(rating.dustGroup) < DUST_GROUPS.indexOf(hazard.dustGroup))
      reasons.push(`dust group ${rating.dustGroup} does not cover ${hazard.dustGroup}`);
    if (rating.maxSurfaceTempC > hazard.maxSurfaceTempC)
      reasons.push(`maximum surface temperature ${rating.maxSurfaceTempC} C exceeds the ${hazard.maxSurfaceTempC} C the zone allows`);
  } else {
    if (rating.gasGroup === undefined || rating.tClass === undefined)
      return [`no gas rating (set_ex_rating gasGroup and tClass) for gas zone ${hazard.zone}`];
    if (GAS_GROUPS.indexOf(rating.gasGroup) < GAS_GROUPS.indexOf(hazard.gasGroup))
      reasons.push(`gas group ${rating.gasGroup} does not cover ${hazard.gasGroup}`);
    if (T_CLASSES.indexOf(rating.tClass) < T_CLASSES.indexOf(hazard.tClass))
      reasons.push(`temperature class ${rating.tClass} is hotter than the required ${hazard.tClass}`);
  }
  const category = isDustHazard(hazard) && rating.dustCategory !== undefined ? rating.dustCategory : rating.category;
  if (category > required)
    reasons.push(`category ${category} is below the category ${required} (EPL ${epl}) that zone ${hazard.zone} needs`);
  if (rating.protection !== undefined && rating.protection.length > 0) {
    const reach = bestReach(rating.protection, atmosphere);
    if (reach === null)
      reasons.push(
        `type(s) of protection ${rating.protection.join(', ')} are not for ${atmosphere === 'G' ? 'gas' : 'dust'} atmospheres (zone ${hazard.zone} needs EPL ${epl})`,
      );
    else if (reach > required)
      reasons.push(
        `type(s) of protection ${rating.protection.join(', ')} reach EPL ${eplName(atmosphere, reach)}, zone ${hazard.zone} needs ${epl}`,
      );
  }
  return reasons;
}

/**
 * Equipment overlapping a hazardous space without a sufficient Ex rating (IEC 60079-10-1 zones, IEC 60079-14 equipment selection: zone 0 category 1 (Ga), zone 1 category 2 (Gb) or better, zone 2 category 3 (Gc) or better).
 * @invariant checks equipment (category `equipment`) and any other object that carries a rating; an unrated one is a finding, a rating is never defaulted
 */
export function hazardFindings(doc: CadDocument): SpaceFinding[] {
  const slice = getSpaces(doc);
  const hazardous = spacesOf(slice).filter((space) => space.hazard !== undefined);
  if (hazardous.length === 0) return [];
  const objects = spaceObjects(doc).filter((object) => object.kind === 'equipment' || Object.hasOwn(slice.ratings, object.id));
  const findings: SpaceFinding[] = [];
  for (const space of hazardous) {
    const volume = volumeOf(doc, space);
    const hazard = space.hazard as Hazard;
    if (volume === null) continue;
    for (const object of intruders(space, volume, objects, true)) {
      const reasons = ratingShortfalls(hazard, Object.hasOwn(slice.ratings, object.id) ? slice.ratings[object.id] : undefined);
      if (reasons.length > 0)
        findings.push({
          code: 'SPC_HAZARD_RATING',
          severity: 'warning',
          spaceId: space.id,
          objectIds: [object.id],
          message: `${object.tag} (${object.id}) in ${space.name} (zone ${hazard.zone}, ${isDustHazard(hazard) ? `${hazard.dustGroup}, max ${hazard.maxSurfaceTempC} C` : `${hazard.gasGroup}, ${hazard.tClass}`}): ${reasons.join('; ')}`,
        });
    }
  }
  return findings;
}

/** `{ total, errors, byCode }` of a finding list. */
export function countFindings(findings: readonly SpaceFinding[]): { total: number; errors: number; byCode: Record<string, number> } {
  const byCode: Record<string, number> = {};
  for (const finding of findings) byCode[finding.code] = (byCode[finding.code] ?? 0) + 1;
  return { total: findings.length, errors: findings.filter((finding) => finding.severity === 'error').length, byCode };
}
