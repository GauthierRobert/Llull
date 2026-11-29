// Pure helpers of the keyframe viewport player and timeline (RV-M8). The interpolation itself is core `documentAtKeyframes`; no three.js.

import { keyframeTracksOf } from '@core/geometry/keyframePose';
import { keyframeDuration, type KeyframeTrack } from '@core/model/keyframes';
import type { CadDocument } from '@core/model/types';
import type { KeyedSceneValues } from '@ui/store/keyedSceneStore';

/** Playhead after `delta` seconds, looping over `duration` (a document without a span stays where it is). */
export function advanceKeyframeTime(t: number, delta: number, duration: number): number {
  if (!(duration > 0)) return t;
  const next = t + delta;
  return next >= duration ? next % duration : next;
}

/**
 * The part of `doc` the keyframes can change: the tracked entities, the members of tracked groups, the groups themselves and the
 * keyframes. Evaluating this small document instead of the whole one keeps the per-frame cost proportional to the keyed objects.
 */
export function keyedSubdocument(doc: CadDocument): CadDocument {
  const entities: CadDocument['entities'] = {};
  const groups: CadDocument['groups'] = {};
  for (const track of keyframeTracksOf(doc)) {
    const entity = Object.hasOwn(doc.entities, track.targetId) ? doc.entities[track.targetId] : undefined;
    if (entity !== undefined) {
      entities[track.targetId] = entity;
      continue;
    }
    const group = Object.hasOwn(doc.groups, track.targetId) ? doc.groups[track.targetId] : undefined;
    if (group === undefined) continue;
    groups[track.targetId] = group;
    for (const id of group.memberIds) {
      const member = Object.hasOwn(doc.entities, id) ? doc.entities[id] : undefined;
      if (member !== undefined) entities[id] = member;
    }
  }
  return { ...doc, entities, groups };
}

/** Span of the document's keyframes in seconds (0 for none). */
export const keyframeSpan = (doc: Pick<CadDocument, 'keyframes'>): number => keyframeDuration(keyframeTracksOf(doc));

/** Tracks whose target is one of `ids`. */
export const tracksOfTargets = (doc: Pick<CadDocument, 'keyframes'>, ids: readonly string[]): KeyframeTrack[] =>
  keyframeTracksOf(doc).filter((track) => ids.includes(track.targetId));

/** Ascending, distinct key times (seconds) over the tracks of `ids`. */
export function keyTimesOf(doc: Pick<CadDocument, 'keyframes'>, ids: readonly string[]): number[] {
  const times: number[] = [];
  for (const track of tracksOfTargets(doc, ids))
    for (const key of track.keys) if (!times.some((time) => Math.abs(time - key.t) <= 1e-9)) times.push(key.t);
  return times.sort((a, b) => a - b);
}

/** Colour of every entity a `color` track keys, at the posed document (entity id -> `#rrggbb`). */
export function keyedColours(doc: Pick<CadDocument, 'keyframes'>, posed: CadDocument): ReadonlyMap<string, string> {
  const colours = new Map<string, string>();
  for (const track of keyframeTracksOf(doc)) {
    if (track.property !== 'color') continue;
    const colour = (posed.entities[track.targetId] as { color?: unknown } | undefined)?.color;
    if (typeof colour === 'string') colours.set(track.targetId, colour);
  }
  return colours;
}

const SCENE_PROPERTIES = ['intensity', 'lightColor', 'coneAngle', 'focalLength', 'focusDistance', 'fStop'] as const;

/** Keyed light and lens values of every scene object a track of those properties drives, read off the posed document. */
export function keyedSceneValues(doc: Pick<CadDocument, 'keyframes'>, posed: CadDocument): ReadonlyMap<string, KeyedSceneValues> {
  const values = new Map<string, KeyedSceneValues>();
  for (const track of keyframeTracksOf(doc)) {
    const property = SCENE_PROPERTIES.find((name) => name === track.property);
    if (property === undefined) continue;
    const posedEntity = posed.entities[track.targetId] as unknown as
      | Partial<Record<(typeof SCENE_PROPERTIES)[number], unknown>>
      | undefined;
    const value = posedEntity?.[property];
    if (typeof value !== 'number' && typeof value !== 'string') continue;
    values.set(track.targetId, { ...values.get(track.targetId), [property]: value });
  }
  return values;
}

/** True when two keyed scene maps hold the same numbers and colours. */
export function sameKeyedScene(a: ReadonlyMap<string, KeyedSceneValues>, b: ReadonlyMap<string, KeyedSceneValues>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, left] of a) {
    const right = b.get(id);
    if (right === undefined || JSON.stringify(left) !== JSON.stringify(right)) return false;
  }
  return true;
}
