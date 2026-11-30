/**
 * Minimal MAVLink framing (v2 encode, v1 + v2 decode, unsigned): a field table in wire order (the XML fields sorted by size, extensions last)
 * drives one payload codec; CRC-16/MCRF4XX over the header, payload and the message's CRC_EXTRA. Pure bytes; the TCP socket is the server's.
 * Payload semantics (v2): trailing zero bytes are cut when encoding and restored when decoding.
 */

type MavScalar = 'u8' | 'u16' | 'i16' | 'u32' | 'i32' | 'u64' | 'f32';

export interface MavField {
  readonly name: string;
  readonly type: MavScalar;
  /** Array length; absent = a scalar. */
  readonly count?: number;
  /** Extension field (after the base fields; not in the CRC_EXTRA). */
  readonly extension?: true;
}

export interface MavSpec {
  readonly id: number;
  readonly name: string;
  /** Seed byte of the checksum, derived from the message definition (common.xml / minimal.xml). */
  readonly crcExtra: number;
  /** Wire order. */
  readonly fields: readonly MavField[];
}

export type MavValues = Readonly<Record<string, number | readonly number[]>>;

const SIZE: Readonly<Record<MavScalar, number>> = { u8: 1, u16: 2, i16: 2, u32: 4, i32: 4, u64: 8, f32: 4 };

const lengthOf = (field: MavField): number => (field.count === undefined ? 1 : field.count);
const byteAt = (bytes: Uint8Array, index: number): number => bytes[index] ?? 0;
const u16At = (bytes: Uint8Array, index: number): number => byteAt(bytes, index) | (byteAt(bytes, index + 1) << 8);

export const payloadLength = (spec: MavSpec): number => spec.fields.reduce((sum, f) => sum + SIZE[f.type] * lengthOf(f), 0);

const V1_MAGIC = 0xfe;
const V2_MAGIC = 0xfd;
const SIGNATURE_BYTES = 13;
const SIGNED_FLAG = 1;

/** CRC-16/MCRF4XX (X.25) accumulate, as the MAVLink reference implementation. */
export function crcAccumulate(bytes: Uint8Array, start: number, end: number, crc = 0xffff): number {
  let value = crc;
  for (let i = start; i < end; i++) {
    let tmp = (byteAt(bytes, i) ^ (value & 0xff)) & 0xff;
    tmp = (tmp ^ (tmp << 4)) & 0xff;
    value = ((value >> 8) ^ (tmp << 8) ^ (tmp << 3) ^ (tmp >> 4)) & 0xffff;
  }
  return value;
}

function writeScalar(view: DataView, at: number, type: MavScalar, value: number): void {
  switch (type) {
    case 'u8':
      view.setUint8(at, value);
      return;
    case 'u16':
      view.setUint16(at, value, true);
      return;
    case 'i16':
      view.setInt16(at, value, true);
      return;
    case 'u32':
      view.setUint32(at, value, true);
      return;
    case 'i32':
      view.setInt32(at, value, true);
      return;
    case 'u64':
      view.setBigUint64(at, BigInt(Math.max(0, Math.round(value))), true);
      return;
    case 'f32':
      view.setFloat32(at, value, true);
      return;
  }
}

function readScalar(view: DataView, at: number, type: MavScalar): number {
  switch (type) {
    case 'u8':
      return view.getUint8(at);
    case 'u16':
      return view.getUint16(at, true);
    case 'i16':
      return view.getInt16(at, true);
    case 'u32':
      return view.getUint32(at, true);
    case 'i32':
      return view.getInt32(at, true);
    case 'u64':
      return Number(view.getBigUint64(at, true));
    case 'f32':
      return view.getFloat32(at, true);
  }
}

/** Full-length payload of `values` (missing fields 0). */
export function encodePayload(spec: MavSpec, values: MavValues): Uint8Array {
  const bytes = new Uint8Array(payloadLength(spec));
  const view = new DataView(bytes.buffer);
  let at = 0;
  for (const field of spec.fields) {
    const given = values[field.name];
    for (let i = 0; i < lengthOf(field); i++) {
      const value = Array.isArray(given) ? given[i] : given;
      writeScalar(view, at, field.type, typeof value === 'number' ? value : 0);
      at += SIZE[field.type];
    }
  }
  return bytes;
}

/** Fields of a payload of any length up to the full one (shorter = v2 truncation, zero-extended). */
export function decodePayload(spec: MavSpec, payload: Uint8Array): MavValues {
  const full = new Uint8Array(payloadLength(spec));
  full.set(payload.subarray(0, full.length));
  const view = new DataView(full.buffer);
  const out: Record<string, number | readonly number[]> = {};
  let at = 0;
  for (const field of spec.fields) {
    const values: number[] = [];
    for (let i = 0; i < lengthOf(field); i++) {
      values.push(readScalar(view, at, field.type));
      at += SIZE[field.type];
    }
    out[field.name] = field.count === undefined ? (values[0] ?? 0) : values;
  }
  return out;
}

export interface MavHeader {
  readonly sequence: number;
  readonly systemId: number;
  readonly componentId: number;
}

/** One MAVLink v2 frame (trailing zero payload bytes cut, at least one byte kept). */
export function encodeFrame(spec: MavSpec, values: MavValues, header: MavHeader): Uint8Array {
  const full = encodePayload(spec, values);
  let length = full.length;
  while (length > 1 && full[length - 1] === 0) length--;
  const frame = new Uint8Array(10 + length + 2);
  frame.set([
    V2_MAGIC,
    length,
    0,
    0,
    header.sequence & 0xff,
    header.systemId & 0xff,
    header.componentId & 0xff,
    spec.id & 0xff,
    (spec.id >> 8) & 0xff,
    (spec.id >> 16) & 0xff,
  ]);
  frame.set(full.subarray(0, length), 10);
  const crc = crcAccumulate(new Uint8Array([spec.crcExtra]), 0, 1, crcAccumulate(frame, 1, 10 + length));
  frame[10 + length] = crc & 0xff;
  frame[11 + length] = crc >> 8;
  return frame;
}

interface MavMessage {
  readonly id: number;
  readonly header: MavHeader;
  readonly payload: Uint8Array;
}

/** Counts of what the parser dropped. */
export interface MavParserStats {
  /** Frames of a message id without a spec (not validated, skipped). */
  unknown: number;
  /** Frames of a known id whose checksum is wrong, and v2 frames with an unsupported incompat flag. */
  rejected: number;
  /** Bytes skipped while looking for a frame start. */
  skippedBytes: number;
}

export interface MavParser {
  readonly stats: MavParserStats;
  /** Feed stream bytes; returns the complete, checksum-valid messages of the specs it knows, in order. */
  push(chunk: Uint8Array): MavMessage[];
}

interface FrameShape {
  readonly headerBytes: number;
  readonly signed: boolean;
}

function frameShape(buffer: Uint8Array): FrameShape | null {
  if (buffer[0] === V1_MAGIC) return { headerBytes: 6, signed: false };
  if (buffer[0] === V2_MAGIC) return { headerBytes: 10, signed: buffer.length > 2 && (byteAt(buffer, 2) & SIGNED_FLAG) !== 0 };
  return null;
}

export function createMavParser(specs: readonly MavSpec[]): MavParser {
  const byId = new Map(specs.map((spec) => [spec.id, spec]));
  const stats: MavParserStats = { unknown: 0, rejected: 0, skippedBytes: 0 };
  let buffer: Uint8Array = new Uint8Array(0);

  function take(out: MavMessage[]): boolean {
    const shape = frameShape(buffer);
    if (shape === null) {
      const next = buffer.findIndex((byte) => byte === V1_MAGIC || byte === V2_MAGIC);
      const drop = next < 0 ? buffer.length : next;
      stats.skippedBytes += drop;
      buffer = buffer.subarray(drop);
      return buffer.length > 0;
    }
    if (buffer.length < shape.headerBytes) return false;
    const length = byteAt(buffer, 1);
    const total = shape.headerBytes + length + 2 + (shape.signed ? SIGNATURE_BYTES : 0);
    if (buffer.length < total) return false;
    const v2 = buffer[0] === V2_MAGIC;
    const id = v2 ? u16At(buffer, 7) | (byteAt(buffer, 9) << 16) : byteAt(buffer, 5);
    const spec = byId.get(id);
    const frame = buffer.subarray(0, total);
    buffer = buffer.subarray(total);
    if (spec === undefined) {
      stats.unknown++;
      return true;
    }
    const end = shape.headerBytes + length;
    if (v2 && (byteAt(frame, 2) & ~SIGNED_FLAG) !== 0) {
      stats.rejected++;
      return true;
    }
    const crc = crcAccumulate(new Uint8Array([spec.crcExtra]), 0, 1, crcAccumulate(frame, 1, end));
    if (crc !== u16At(frame, end)) {
      stats.rejected++;
      return true;
    }
    const sequence = byteAt(frame, v2 ? 4 : 2);
    out.push({
      id,
      header: { sequence, systemId: byteAt(frame, v2 ? 5 : 3), componentId: byteAt(frame, v2 ? 6 : 4) },
      payload: frame.slice(shape.headerBytes, end),
    });
    return true;
  }

  return {
    stats,
    push(chunk) {
      const joined = new Uint8Array(buffer.length + chunk.length);
      joined.set(buffer);
      joined.set(chunk, buffer.length);
      buffer = joined;
      const out: MavMessage[] = [];
      while (buffer.length > 0 && take(out));
      return out;
    },
  };
}
