/**
 * The `feature` recipe node (07 FTR §3.1): its content-hash text and the check of an untrusted node (loaded file, live snapshot).
 * @invariant the key text covers every geometric field and EXCLUDES the non-geometric `fastener` and a cosmetic `thread` of a hole; a modelled thread is geometry and is covered
 */

import { HOLE_KINDS, THREAD_FAMILIES, type HoleExtent } from '../model/features';
import { isFiniteNumber, isPositiveNumber } from '../lib/isFiniteNumber';
import { isRecord } from '../lib/isRecord';
import { isVec3 } from '../lib/vec3';
import type { FeatureRecipe } from './featureLowering';

function extentKey(extent: HoleExtent): ReadonlyArray<string | number | null> {
  if (extent.kind === 'blind') return ['blind', extent.depth, extent.drillPointAngle ?? null];
  return extent.kind === 'through_all' ? ['through_all'] : [extent.kind, extent.depth];
}

/** Hash input of a feature node; `sourceKey` is the `recipeKey` of its source. */
export function featureKeyText(node: FeatureRecipe, sourceKey: string): string {
  const frame = JSON.stringify([node.frame.origin, node.frame.normal, node.frame.xDir]);
  if (node.feature === 'rib') {
    const { path, thickness, height, symmetric } = node.rib;
    return `feature(${sourceKey},rib,${frame},${JSON.stringify([path, thickness, height, symmetric])})`;
  }
  if (node.feature === 'pocket') {
    const { outline, depth, cornerRadius, floorFillet, islands } = node.pocket;
    const posts = islands === undefined || islands.length === 0 ? '' : `,${JSON.stringify(islands)}`;
    return `feature(${sourceKey},pocket,${frame},${JSON.stringify([outline, depth, cornerRadius, floorFillet])}${posts})`;
  }
  const { kind, diameter, cboreDiameter, cboreDepth, cskDiameter, cskAngle, thread } = node.hole;
  const spec: Array<string | number | null> = [
    kind,
    diameter,
    cboreDiameter ?? null,
    cboreDepth ?? null,
    cskDiameter ?? null,
    cskAngle ?? null,
  ];
  if (thread?.modelled === true)
    spec.push(JSON.stringify([thread.pitch ?? null, thread.majorDiameter ?? null, thread.depth ?? null, thread.handedness ?? 'right']));
  const extent = extentKey(node.extent);
  return `feature(${sourceKey},hole,${frame},${JSON.stringify(node.points)},${JSON.stringify(spec)},${JSON.stringify(extent)})`;
}

const isPoint2 = (value: unknown): boolean => Array.isArray(value) && value.length === 2 && value.every(isFiniteNumber);
const optionalPositive = (value: unknown): boolean => value === undefined || isPositiveNumber(value);

function holeError(node: Record<string, unknown>): string | null {
  const { points, hole, extent } = node;
  if (!Array.isArray(points) || points.length === 0 || !points.every(isPoint2))
    return 'feature hole: points must be a non-empty list of finite [u, v]';
  if (!isRecord(hole) || !(HOLE_KINDS as readonly unknown[]).includes(hole['kind']))
    return `feature hole: unknown hole kind '${String(isRecord(hole) ? hole['kind'] : hole)}'`;
  if (
    ![hole['diameter']].every(isPositiveNumber) ||
    !['cboreDiameter', 'cboreDepth', 'cskDiameter'].every((key) => optionalPositive(hole[key]))
  )
    return 'feature hole: diameters and depths must be > 0';
  const angle = hole['cskAngle'];
  if (angle !== undefined && !(isFiniteNumber(angle) && angle > 0 && angle < 180))
    return 'feature hole: cskAngle must be in (0, 180) degrees';
  const thread = hole['thread'];
  if (thread !== undefined) {
    const valid =
      isRecord(thread) && typeof thread['designation'] === 'string' && (THREAD_FAMILIES as readonly unknown[]).includes(thread['family']);
    if (!valid) return 'feature hole: thread needs a designation and a known family';
    if (thread['modelled'] === true && !(isPositiveNumber(thread['pitch']) && isPositiveNumber(thread['majorDiameter'])))
      return 'feature hole: a modelled thread needs pitch and majorDiameter > 0';
  }
  if (!isRecord(extent)) return 'feature hole: extent is required';
  if (extent['kind'] === 'through_all') return null;
  if (extent['kind'] === 'up_to_next' || extent['kind'] === 'up_to_face')
    return isPositiveNumber(extent['depth']) ? null : `feature hole: ${extent['kind']} depth must be > 0`;
  if (extent['kind'] !== 'blind') return `feature hole: unknown extent '${String(extent['kind'])}'`;
  const tip = extent['drillPointAngle'];
  if (!isPositiveNumber(extent['depth'])) return 'feature hole: blind depth must be > 0';
  return tip === undefined || (isFiniteNumber(tip) && tip > 0 && tip < 180)
    ? null
    : 'feature hole: drillPointAngle must be in (0, 180) degrees';
}

const isLoop = (value: unknown): boolean => Array.isArray(value) && value.length >= 3 && value.every(isPoint2);

function ribError(node: Record<string, unknown>): string | null {
  const rib = node['rib'];
  if (!isRecord(rib)) return 'feature rib: rib is required';
  const { path, thickness, height, symmetric } = rib;
  if (!Array.isArray(path) || path.length < 2 || !path.every(isPoint2)) return 'feature rib: path needs >= 2 finite [u, v] points';
  if (!isPositiveNumber(thickness) || !isPositiveNumber(height)) return 'feature rib: thickness and height must be > 0';
  return typeof symmetric === 'boolean' ? null : 'feature rib: symmetric must be a boolean';
}

function pocketError(node: Record<string, unknown>): string | null {
  const pocket = node['pocket'];
  if (!isRecord(pocket)) return 'feature pocket: pocket is required';
  const { outline, depth, cornerRadius, floorFillet, islands } = pocket;
  if (!isLoop(outline)) return 'feature pocket: outline needs >= 3 finite [u, v] vertices';
  if (islands !== undefined && !(Array.isArray(islands) && islands.every(isLoop)))
    return 'feature pocket: every island needs >= 3 finite [u, v] vertices';
  if (depth !== 'through' && !isPositiveNumber(depth)) return "feature pocket: depth must be > 0 or 'through'";
  if (!isFiniteNumber(cornerRadius) || cornerRadius < 0) return 'feature pocket: cornerRadius must be >= 0';
  if (!isFiniteNumber(floorFillet) || floorFillet < 0 || floorFillet > cornerRadius)
    return 'feature pocket: floorFillet must be in [0, cornerRadius]';
  return optionalPositive(pocket['toolDiameter']) ? null : 'feature pocket: toolDiameter must be > 0';
}

/** Error text of a malformed `feature` node (everything but `source`), or null. */
export function featureError(node: Record<string, unknown>): string | null {
  const frame = node['frame'];
  if (!isRecord(frame) || !isVec3(frame['origin']) || !isVec3(frame['normal']) || !isVec3(frame['xDir']))
    return 'feature: frame needs finite origin, normal and xDir';
  if (node['feature'] === 'hole') return holeError(node);
  if (node['feature'] === 'pocket') return pocketError(node);
  if (node['feature'] === 'rib') return ribError(node);
  return `feature: unknown feature '${String(node['feature'])}'`;
}
