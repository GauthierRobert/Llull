/**
 * Evaluating `document.keyframes` at a time (RV1 RV-M8): the one implementation behind the viewport player and render_animation's `keyframes` source.
 * Pure arithmetic on tuples, no three.js. Entity tracks hold absolute values; group tracks (`position`, `rotation`) are offsets applied to the members
 * after the members' own tracks, the rotation turning each member about the centroid of the members' positions (the default pivot of animation clips).
 */

import type { CadDocument, Entity } from '../model/types';
import type { Vec3 } from '../model/vectors';
import { keyframeValueKind, type Keyframe, type KeyframeProperty, type KeyframeTrack, type KeyframeValue } from '../model/keyframes';
import { applyMat3, eulerFromMat, matFromEulerXYZ, mulMat3 } from '../lib/axisRotation';
import { parseHexRgb } from '../lib/isHexColor';
import { pow } from '../lib/pow';

const srgbToLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4));
const linearToSrgb = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * pow(c, 1 / 2.4) - 0.055);

const lerp = (a: number, b: number, s: number): number => a + (b - a) * s;

/** Hex colour between `a` and `b`, mixed in linear RGB. */
function mixColours(a: string, b: string, s: number): string {
  const [from, to] = [parseHexRgb(a), parseHexRgb(b)];
  if (from === null || to === null) return a;
  const channel = (i: number): string => {
    const linear = lerp(srgbToLinear((from[i] ?? 0) / 255), srgbToLinear((to[i] ?? 0) / 255), s);
    return Math.round(Math.min(1, Math.max(0, linearToSrgb(linear))) * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(0)}${channel(1)}${channel(2)}`;
}

/** Eased fraction of a segment: `linear` s, `ease` smoothstep, `step` 0 (the left value holds until the next key). */
function segmentFraction(interpolation: Keyframe['interpolation'], s: number): number {
  if (interpolation === 'step') return 0;
  return interpolation === 'ease' ? s * s * (3 - 2 * s) : s;
}

function mixValues(property: KeyframeProperty, a: KeyframeValue, b: KeyframeValue, s: number): KeyframeValue {
  switch (keyframeValueKind(property)) {
    case 'vec3': {
      const [va, vb] = [a as Vec3, b as Vec3];
      return [lerp(va[0], vb[0], s), lerp(va[1], vb[1], s), lerp(va[2], vb[2], s)];
    }
    case 'colour':
      return mixColours(a as string, b as string, s);
    case 'scalar':
      return lerp(a as number, b as number, s);
  }
}

/**
 * Value of `track` at `t` seconds: the first value before the first key, the last value from the last key on, between two keys the interpolation of the left key.
 * @invariant at a key time the result is that key's value exactly
 */
export function keyframeValueAt(track: KeyframeTrack, t: number): KeyframeValue {
  const { keys } = track;
  const first = keys[0] as Keyframe;
  const last = keys[keys.length - 1] as Keyframe;
  if (t <= first.t) return first.value;
  if (t >= last.t) return last.value;
  const right = keys.findIndex((key) => key.t > t);
  const [left, next] = [keys[right - 1] as Keyframe, keys[right] as Keyframe];
  const s = segmentFraction(left.interpolation, (t - left.t) / (next.t - left.t));
  return s === 0 ? left.value : mixValues(track.property, left.value, next.value, s);
}

/** True when `property` of a track can be written on `entity` (the track is ignored otherwise: the entity changed kind since it was keyed). */
export function keyframeAppliesTo(property: KeyframeProperty, entity: Entity): boolean {
  switch (property) {
    case 'position':
    case 'rotation':
    case 'color':
      return true;
    case 'scale':
      return entity.kind === 'instance';
    case 'intensity':
    case 'lightColor':
      return entity.kind === 'light';
    case 'coneAngle':
      return entity.kind === 'light' && entity.lightType === 'spot';
    case 'focalLength':
    case 'focusDistance':
    case 'fStop':
      return entity.kind === 'camera';
  }
}

/** The value `property` has on `entity` now, or undefined when it has none (a pinhole camera has no fStop). */
export function currentKeyframeValue(entity: Entity, property: KeyframeProperty): KeyframeValue | undefined {
  if (!keyframeAppliesTo(property, entity)) return undefined;
  switch (property) {
    case 'scale':
      return entity.kind === 'instance' ? (entity.scale ?? [1, 1, 1]) : undefined;
    case 'intensity':
      return entity.kind === 'light' ? entity.intensity : undefined;
    case 'lightColor':
      return entity.kind === 'light' ? entity.lightColor : undefined;
    case 'coneAngle':
      return entity.kind === 'light' ? entity.coneAngle : undefined;
    case 'focalLength':
    case 'focusDistance':
    case 'fStop':
      return entity.kind === 'camera' ? entity[property] : undefined;
    default:
      return entity[property];
  }
}

function withValue(entity: Entity, property: KeyframeProperty, value: KeyframeValue): Entity {
  return { ...entity, [property]: value } as Entity;
}

/** Tracks of `doc` in track-id order. */
export const keyframeTracksOf = (doc: Pick<CadDocument, 'keyframes'>): KeyframeTrack[] => Object.values(doc.keyframes ?? {});

function applyGroupOffsets(
  entities: CadDocument['entities'],
  doc: CadDocument,
  offsets: ReadonlyMap<string, { position?: Vec3; rotation?: Vec3 }>,
): void {
  for (const [groupId, offset] of offsets) {
    const members = (Object.hasOwn(doc.groups, groupId) ? doc.groups[groupId]?.memberIds : undefined) ?? [];
    const present = members.filter((id) => entities[id] !== undefined);
    if (present.length === 0) continue;
    const centroid: Vec3 = [0, 1, 2].map(
      (axis) => present.reduce((sum, id) => sum + ((entities[id] as Entity).position[axis] ?? 0), 0) / present.length,
    ) as unknown as Vec3;
    const turn = offset.rotation !== undefined && offset.rotation.some((c) => c !== 0) ? matFromEulerXYZ(offset.rotation) : null;
    for (const id of present) {
      const entity = entities[id] as Entity;
      let { position, rotation } = entity;
      if (turn !== null) {
        const rel = applyMat3(turn, [position[0] - centroid[0], position[1] - centroid[1], position[2] - centroid[2]]);
        position = [centroid[0] + rel[0], centroid[1] + rel[1], centroid[2] + rel[2]];
        rotation = eulerFromMat(mulMat3(turn, matFromEulerXYZ(rotation)));
      }
      if (offset.position !== undefined)
        position = [position[0] + offset.position[0], position[1] + offset.position[1], position[2] + offset.position[2]];
      entities[id] = { ...entity, position, rotation };
    }
  }
}

/**
 * Copy of `doc` with every keyframed property at its value `t` seconds in; the keyframes stay in it.
 * @invariant pure; a track whose target no longer exists, or whose property does not apply to the target's kind, changes nothing; untracked entities keep their object
 */
export function documentAtKeyframes(doc: CadDocument, t: number): CadDocument {
  const tracks = keyframeTracksOf(doc);
  if (tracks.length === 0) return doc;
  const entities: CadDocument['entities'] = { ...doc.entities };
  const groupOffsets = new Map<string, { position?: Vec3; rotation?: Vec3 }>();
  for (const track of tracks) {
    const entity = Object.hasOwn(doc.entities, track.targetId) ? entities[track.targetId] : undefined;
    if (entity !== undefined) {
      if (keyframeAppliesTo(track.property, entity))
        entities[track.targetId] = withValue(entity, track.property, keyframeValueAt(track, t));
      continue;
    }
    if (!Object.hasOwn(doc.groups, track.targetId) || (track.property !== 'position' && track.property !== 'rotation')) continue;
    groupOffsets.set(track.targetId, { ...groupOffsets.get(track.targetId), [track.property]: keyframeValueAt(track, t) as Vec3 });
  }
  applyGroupOffsets(entities, doc, groupOffsets);
  return { ...doc, entities };
}
