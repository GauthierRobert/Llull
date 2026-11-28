/**
 * Time-series batch encoding (RV1 §5g RV-M7): the bytes a series store keeps under `sha256(bytes)`.
 * Layout, little endian: "LLTS", u32 version (1), u32 tagCount, per tag in ascending tag order: u32 nameLength, name (utf8), u32 n, f64 t[n], f64 v[n].
 * @invariant encode is a pure function of the samples (tags sorted ascending), so equal samples give equal bytes and equal keys
 * @invariant decode never allocates more than the bytes it was given can fill, refuses trailing bytes, unsorted / duplicate tags, non-finite
 *   numbers and descending times, and never throws
 */

/** One tag's samples: epoch milliseconds ascending (ties allowed), finite values, equal lengths. */
interface SeriesTag {
  readonly tag: string;
  readonly t: Float64Array;
  readonly v: Float64Array;
}

export interface SeriesSamples {
  readonly tags: ReadonlyArray<SeriesTag>;
}

export const SERIES_MAX_TAGS = 10_000;
const SERIES_MAX_SAMPLES = 5_000_000;
const MAX_NAME_BYTES = 256;
const VERSION = 1;
const MAGIC = [0x4c, 0x4c, 0x54, 0x53];
const HEADER_BYTES = 12;

export type SeriesDecodeResult = { readonly ok: true; readonly samples: SeriesSamples } | { readonly ok: false; readonly problem: string };

const byTag = (a: SeriesTag, b: SeriesTag): number => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0);

/** The bytes of `samples` (tags sorted ascending by name). Callers pass finite, ascending, equal-length series. */
export function encodeSeries(samples: SeriesSamples): Uint8Array {
  const tags = [...samples.tags].sort(byTag);
  const encoder = new TextEncoder();
  const names = tags.map((entry) => encoder.encode(entry.tag));
  const size = tags.reduce((sum, entry, i) => sum + 8 + (names[i]?.length ?? 0) + 16 * entry.t.length, HEADER_BYTES);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  bytes.set(MAGIC, 0);
  view.setUint32(4, VERSION, true);
  view.setUint32(8, tags.length, true);
  let at = HEADER_BYTES;
  tags.forEach((entry, i) => {
    const name = names[i] ?? new Uint8Array(0);
    view.setUint32(at, name.length, true);
    bytes.set(name, at + 4);
    at += 4 + name.length;
    view.setUint32(at, entry.t.length, true);
    at += 4;
    for (let k = 0; k < entry.t.length; k++) view.setFloat64(at + 8 * k, entry.t[k] ?? 0, true);
    at += 8 * entry.t.length;
    for (let k = 0; k < entry.v.length; k++) view.setFloat64(at + 8 * k, entry.v[k] ?? 0, true);
    at += 8 * entry.v.length;
  });
  return bytes;
}

const refuse = (problem: string): SeriesDecodeResult => ({ ok: false, problem });

interface Cursor {
  at: number;
}

function readNumbers(view: DataView, cursor: Cursor, count: number): Float64Array | null {
  const out = new Float64Array(count);
  for (let k = 0; k < count; k++) {
    const value = view.getFloat64(cursor.at + 8 * k, true);
    if (!Number.isFinite(value)) return null;
    out[k] = value;
  }
  cursor.at += 8 * count;
  return out;
}

/** The samples of `bytes`, or the first problem found. `maxSamples` bounds the total sample count (default 5,000,000). */
export function decodeSeries(bytes: Uint8Array, maxSamples: number = SERIES_MAX_SAMPLES): SeriesDecodeResult {
  if (bytes.length < HEADER_BYTES || MAGIC.some((byte, i) => bytes[i] !== byte)) return refuse('not a series batch (bad magic)');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) !== VERSION) return refuse(`unsupported series batch version ${view.getUint32(4, true)}`);
  const tagCount = view.getUint32(8, true);
  if (tagCount > SERIES_MAX_TAGS) return refuse(`tag count ${tagCount} exceeds ${SERIES_MAX_TAGS}`);
  const cursor: Cursor = { at: HEADER_BYTES };
  const tags: SeriesTag[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let total = 0;
  for (let i = 0; i < tagCount; i++) {
    if (cursor.at + 4 > bytes.length) return refuse('truncated tag header');
    const nameLength = view.getUint32(cursor.at, true);
    if (nameLength === 0 || nameLength > MAX_NAME_BYTES || cursor.at + 8 + nameLength > bytes.length)
      return refuse(`tag ${i}: bad name length`);
    let tag: string;
    try {
      tag = decoder.decode(bytes.subarray(cursor.at + 4, cursor.at + 4 + nameLength));
    } catch {
      return refuse(`tag ${i}: name is not valid utf-8`);
    }
    cursor.at += 4 + nameLength;
    const previous = tags[tags.length - 1];
    if (previous !== undefined && !(previous.tag < tag)) return refuse(`tag '${tag}' is not in strictly ascending order`);
    const n = view.getUint32(cursor.at, true);
    cursor.at += 4;
    total += n;
    if (total > maxSamples) return refuse(`more than ${maxSamples} samples`);
    if (cursor.at + 16 * n > bytes.length) return refuse(`tag '${tag}': truncated samples`);
    const t = readNumbers(view, cursor, n);
    const v = readNumbers(view, cursor, n);
    if (t === null || v === null) return refuse(`tag '${tag}': non-finite number`);
    for (let k = 1; k < n; k++) if ((t[k] as number) < (t[k - 1] as number)) return refuse(`tag '${tag}': times are not ascending`);
    tags.push({ tag, t, v });
  }
  if (cursor.at !== bytes.length) return refuse('trailing bytes after the last tag');
  return { ok: true, samples: { tags } };
}
