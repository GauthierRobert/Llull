/**
 * Change set against a previous manifest (plant 11 S3D, TECHNICAL_SPEC §5.13, V1): object keys and content hashes classify the objects new / changed /
 * unchanged / deleted; `changes.csv` lists them, the deleted keys feed S3D-DAT-08.
 * @invariant pure; keys are `<route>/<tag or id>`; the order is the natural order of keys
 */

import { toCsv } from '@lib/csv';
import { isRecord } from '@lib/isRecord';
import { naturalCompare } from '../../../data/naturalSort';

export interface ObjectHash {
  readonly key: string;
  readonly sha256: string;
}

export type ChangeKind = 'new' | 'changed' | 'unchanged' | 'deleted';

export interface ChangeRow {
  readonly key: string;
  readonly change: ChangeKind;
  readonly previous: string;
  readonly current: string;
}

export interface ChangeSet {
  readonly rows: readonly ChangeRow[];
  readonly counts: Readonly<Record<ChangeKind, number>>;
  readonly deleted: readonly string[];
}

export type PreviousManifest =
  | { readonly ok: true; readonly objects: readonly ObjectHash[]; readonly timestamp: string }
  | { readonly ok: false; readonly message: string };

/** Bounds of a previous manifest text (TECHNICAL_SPEC §13): characters, objects, characters of one key. */
export const MAX_PREVIOUS_MANIFEST_CHARS = 16 * 1024 * 1024;
const MAX_PREVIOUS_OBJECTS = 200_000;
const MAX_PREVIOUS_KEY_CHARS = 1024;

/** The `objects` of a previous `manifest.json` text; over a bound it is refused before it is parsed (objects / key bounds: before it is walked). */
export function parsePreviousManifest(text: string): PreviousManifest {
  if (text.length > MAX_PREVIOUS_MANIFEST_CHARS)
    return { ok: false, message: `previousManifest is over ${MAX_PREVIOUS_MANIFEST_CHARS} characters` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, message: 'previousManifest is not JSON text' };
  }
  if (!isRecord(parsed) || parsed['format'] !== 'llull-s3d-package/1' || !Array.isArray(parsed['objects']))
    return {
      ok: false,
      message: 'previousManifest is not a manifest.json of an llull S3D package (format llull-s3d-package/1 with an objects list)',
    };
  if (parsed['objects'].length > MAX_PREVIOUS_OBJECTS)
    return { ok: false, message: `previousManifest.objects holds more than ${MAX_PREVIOUS_OBJECTS} entries` };
  const objects: ObjectHash[] = [];
  for (const entry of parsed['objects']) {
    if (!isRecord(entry) || typeof entry['key'] !== 'string' || typeof entry['sha256'] !== 'string')
      return { ok: false, message: 'previousManifest.objects holds an entry without key and sha256' };
    if (entry['key'].length > MAX_PREVIOUS_KEY_CHARS)
      return { ok: false, message: `previousManifest.objects holds a key over ${MAX_PREVIOUS_KEY_CHARS} characters` };
    objects.push({ key: entry['key'], sha256: entry['sha256'] });
  }
  return { ok: true, objects, timestamp: typeof parsed['timestamp'] === 'string' ? parsed['timestamp'] : '' };
}

export function diffObjects(previous: readonly ObjectHash[], current: readonly ObjectHash[]): ChangeSet {
  const before = new Map(previous.map((object) => [object.key, object.sha256]));
  const after = new Map(current.map((object) => [object.key, object.sha256]));
  const rows: ChangeRow[] = [];
  for (const [key, sha256] of after) {
    const old = before.get(key);
    rows.push({ key, change: old === undefined ? 'new' : old === sha256 ? 'unchanged' : 'changed', previous: old ?? '', current: sha256 });
  }
  for (const [key, sha256] of before) if (!after.has(key)) rows.push({ key, change: 'deleted', previous: sha256, current: '' });
  rows.sort((a, b) => naturalCompare(a.key, b.key));
  const counts: Record<ChangeKind, number> = { new: 0, changed: 0, unchanged: 0, deleted: 0 };
  for (const row of rows) counts[row.change] += 1;
  return { rows, counts, deleted: rows.filter((row) => row.change === 'deleted').map((row) => row.key) };
}

export const changesCsv = (set: ChangeSet): string =>
  toCsv(
    ['Key', 'Change', 'PreviousSha256', 'CurrentSha256'],
    set.rows.map((row) => [row.key, row.change, row.previous, row.current]),
  );

/** The S3D-STL-11 wording the manifest repeats when a previous package exists: Import Structure creates, it never updates. */
export const CREATE_ONLY_NOTE =
  'S3D-STL-11: Smart 3D Import Structure creates objects and does not update them; importing the changed steel again may duplicate members, and deleted members stay in the model until removed by hand';
