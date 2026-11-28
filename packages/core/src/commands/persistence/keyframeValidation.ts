/** Load-time validation of the optional `keyframes` slice (RV1 RV-M8): ids, targets' shape, ascending times, value shapes, one track per (target, property). */

import { isRecord } from '../../lib/isRecord';
import { isReservedKey } from '../../lib/reservedKey';
import {
  KEYFRAME_INTERPOLATIONS,
  KEYFRAME_PROPERTIES,
  MAX_KEYFRAME_TRACKS,
  MAX_KEYS_PER_TRACK,
  keyframeValueProblem,
  type KeyframeProperty,
} from '../../model/keyframes';

const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

const isProperty = (value: unknown): value is KeyframeProperty => KEYFRAME_PROPERTIES.some((property) => property === value);

function keysProblem(at: string, property: KeyframeProperty, keys: unknown): string | null {
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_KEYS_PER_TRACK)
    return `${at}.keys must be a list of 1..${MAX_KEYS_PER_TRACK} keys`;
  let previous = -Infinity;
  for (const [index, key] of keys.entries()) {
    const here = `${at}.keys[${index}]`;
    if (!isRecord(key)) return `${here} must be an object`;
    const t = key['t'];
    if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) return `${here}.t must be a finite number of seconds >= 0`;
    if (t <= previous) return `${here}.t must be greater than the previous key's (times strictly ascending)`;
    previous = t;
    if (!KEYFRAME_INTERPOLATIONS.some((mode) => mode === key['interpolation']))
      return `${here}.interpolation must be one of ${KEYFRAME_INTERPOLATIONS.join(', ')}`;
    const problem = keyframeValueProblem(property, key['value']);
    if (problem !== null) return `${here}.value: ${problem}`;
  }
  return null;
}

function trackProblem(id: string, entry: unknown, seen: Set<string>): string | null {
  const at = `keyframes['${id}']`;
  if (isReservedKey(id) || !ID.test(id)) return `${at}: the id must match ${ID.source} and not be a reserved JavaScript property name`;
  if (!isRecord(entry) || entry['id'] !== id) return `${at} must be an object whose id is '${id}'`;
  if (typeof entry['targetId'] !== 'string' || entry['targetId'] === '') return `${at}.targetId must be a non-empty string`;
  const property = entry['property'];
  if (!isProperty(property)) return `${at}.property must be one of ${KEYFRAME_PROPERTIES.join(', ')}`;
  const claim = `${entry['targetId']}\u0000${property}`;
  if (seen.has(claim)) return `${at} duplicates the track of '${entry['targetId']}' ${property} (one track per target and property)`;
  seen.add(claim);
  return keysProblem(at, property, entry['keys']);
}

/** Problems of the optional `keyframes` field of a raw document (absent is valid). */
export function keyframeProblems(doc: Record<string, unknown>): string[] {
  const tracks = doc['keyframes'];
  if (tracks === undefined) return [];
  if (!isRecord(tracks)) return ['keyframes must be an object keyed by track id'];
  const ids = Object.keys(tracks);
  const problems: string[] =
    ids.length > MAX_KEYFRAME_TRACKS ? [`keyframes holds ${ids.length} tracks (limit ${MAX_KEYFRAME_TRACKS})`] : [];
  const seen = new Set<string>();
  for (const id of ids) {
    const problem = trackProblem(id, tracks[id], seen);
    if (problem !== null) problems.push(problem);
  }
  return problems;
}
