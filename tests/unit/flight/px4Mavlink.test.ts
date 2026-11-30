/** MAVLink framing and the PX4 simulator messages (13 FLT M6c): CRC_EXTRA re-derived from the field tables, round trips, stream parsing. */
import { describe, expect, it } from 'vitest';
import {
  createMavParser,
  crcAccumulate,
  decodePayload,
  encodeFrame,
  encodePayload,
  payloadLength,
  type MavSpec,
} from '@dynamics/flight/sitl/px4/mavlink';
import { HEARTBEAT, HIL_ACTUATOR_CONTROLS, HIL_GPS, HIL_SENSOR, HIL_STATE_QUATERNION } from '@dynamics/flight/sitl/px4/mavlinkMessages';

const C_TYPE = { u8: 'uint8_t', u16: 'uint16_t', i16: 'int16_t', u32: 'uint32_t', i32: 'int32_t', u64: 'uint64_t', f32: 'float' } as const;

/** The MAVLink generator's CRC_EXTRA: CRC-16 of "NAME " + "type name " per base field in wire order (+ the array length byte). */
function crcExtraOf(spec: MavSpec): number {
  const text: number[] = [...Buffer.from(`${spec.name} `)];
  for (const field of spec.fields) {
    if (field.extension) continue;
    text.push(...Buffer.from(`${C_TYPE[field.type]} ${field.name} `));
    if (field.count !== undefined) text.push(field.count);
  }
  const crc = crcAccumulate(Uint8Array.from(text), 0, text.length);
  return (crc & 0xff) ^ (crc >> 8);
}

const HEADER = { sequence: 7, systemId: 1, componentId: 1 };

describe('CRC_EXTRA and layouts (common.xml / minimal.xml)', () => {
  it('re-derives the pinned CRC_EXTRA of every message from its field table', () => {
    const pinned: [MavSpec, number][] = [
      [HEARTBEAT, 50],
      [HIL_ACTUATOR_CONTROLS, 47],
      [HIL_SENSOR, 108],
      [HIL_GPS, 124],
      [HIL_STATE_QUATERNION, 4],
    ];
    for (const [spec, extra] of pinned) {
      expect(spec.crcExtra, spec.name).toBe(extra);
      expect(crcExtraOf(spec), spec.name).toBe(extra);
    }
  });

  it('keeps the wire sizes of the definitions (extensions included)', () => {
    expect(payloadLength(HEARTBEAT)).toBe(9);
    expect(payloadLength(HIL_ACTUATOR_CONTROLS)).toBe(81);
    expect(payloadLength(HIL_SENSOR)).toBe(65);
    expect(payloadLength(HIL_GPS)).toBe(39);
    expect(payloadLength(HIL_STATE_QUATERNION)).toBe(64);
  });

  it('matches the CRC-16/MCRF4XX check value', () => {
    const bytes = Uint8Array.from(Buffer.from('123456789'));
    expect(crcAccumulate(bytes, 0, bytes.length)).toBe(0x6f91);
  });
});

describe('payload and frame codec', () => {
  it('round-trips scalars, arrays and 64-bit times', () => {
    const values = { time_usec: 1234567890123, flags: 1, controls: [0.5, 1, 0, -1, ...new Array<number>(12).fill(0)], mode: 129 };
    const back = decodePayload(HIL_ACTUATOR_CONTROLS, encodePayload(HIL_ACTUATOR_CONTROLS, values));
    expect(back).toEqual(values);
  });

  it('cuts trailing zero bytes (v2), keeps one byte, and restores them on decode', () => {
    const frame = encodeFrame(HIL_ACTUATOR_CONTROLS, { time_usec: 1, flags: 0, controls: [], mode: 0 }, HEADER);
    expect(frame[0]).toBe(0xfd);
    expect(frame[1]).toBe(1);
    expect(frame.length).toBe(10 + 1 + 2);
    const empty = encodeFrame(HEARTBEAT, {}, HEADER);
    expect(empty[1]).toBe(1);
    const parser = createMavParser([HEARTBEAT, HIL_ACTUATOR_CONTROLS]);
    const [message] = parser.push(frame);
    expect(decodePayload(HIL_ACTUATOR_CONTROLS, message?.payload ?? new Uint8Array(0))).toMatchObject({ time_usec: 1, mode: 0 });
    expect(message?.header).toEqual(HEADER);
  });

  it('writes the v2 header: magic, length, flags, sequence, ids, 24-bit message id', () => {
    const frame = encodeFrame(HIL_SENSOR, { time_usec: 5, xacc: 1, id: 0 }, HEADER);
    expect([...frame.subarray(0, 10)]).toEqual([0xfd, frame[1], 0, 0, 7, 1, 1, 107, 0, 0]);
  });

  it('decodes a frame whose payload is longer than the known fields (a newer definition)', () => {
    const payload = Uint8Array.from([...encodePayload(HEARTBEAT, { type: 2, base_mode: 128 }), 1, 2, 3]);
    const frame = new Uint8Array(10 + payload.length + 2);
    frame.set([0xfd, payload.length, 0, 0, 1, 1, 1, 0, 0, 0]);
    frame.set(payload, 10);
    const crc = crcAccumulate(Uint8Array.of(HEARTBEAT.crcExtra), 0, 1, crcAccumulate(frame, 1, 10 + payload.length));
    frame[10 + payload.length] = crc & 0xff;
    frame[11 + payload.length] = crc >> 8;
    expect(payload.length).toBe(12);
    const [message] = createMavParser([HEARTBEAT]).push(frame);
    expect(decodePayload(HEARTBEAT, message?.payload ?? new Uint8Array(0))).toMatchObject({ type: 2, base_mode: 128 });
  });
});

describe('stream parser', () => {
  const specs = [HEARTBEAT, HIL_ACTUATOR_CONTROLS];
  const control = (time: number): Uint8Array =>
    encodeFrame(HIL_ACTUATOR_CONTROLS, { time_usec: time, controls: [0.25], mode: 128 }, HEADER);

  it('reassembles frames split at any byte and several frames in one chunk', () => {
    const stream = Uint8Array.from([...control(1), ...encodeFrame(HEARTBEAT, { type: 2 }, HEADER), ...control(3)]);
    const parser = createMavParser(specs);
    const split = [...stream].flatMap((byte) => parser.push(Uint8Array.of(byte)));
    expect(split.map((m) => m.id)).toEqual([93, 0, 93]);
    expect(
      createMavParser(specs)
        .push(stream)
        .map((m) => m.id),
    ).toEqual([93, 0, 93]);
  });

  it('skips garbage between frames, counts a bad checksum and an unknown id, keeps going', () => {
    const bad = control(2).slice();
    bad[12] = (bad[12] ?? 0) ^ 0xff;
    const unknown = encodeFrame({ ...HEARTBEAT, id: 76 }, { type: 1 }, HEADER);
    const parser = createMavParser(specs);
    const messages = parser.push(Uint8Array.from([1, 2, 3, ...control(1), ...bad, ...unknown, 9, ...control(4)]));
    expect(messages.map((m) => decodePayload(HIL_ACTUATOR_CONTROLS, m.payload)['time_usec'])).toEqual([1, 4]);
    expect(parser.stats).toMatchObject({ rejected: 1, unknown: 1, skippedBytes: 4 });
  });

  it('decodes a v1 frame and skips the signature of a signed v2 frame', () => {
    const v2 = encodeFrame(HEARTBEAT, { type: 2, base_mode: 128 }, HEADER);
    const payload = encodePayload(HEARTBEAT, { type: 2, base_mode: 128 });
    const v1 = new Uint8Array(6 + payload.length + 2);
    v1.set([0xfe, payload.length, 3, 1, 1, 0]);
    v1.set(payload, 6);
    const crc = crcAccumulate(Uint8Array.of(HEARTBEAT.crcExtra), 0, 1, crcAccumulate(v1, 1, 6 + payload.length));
    v1[6 + payload.length] = crc & 0xff;
    v1[7 + payload.length] = crc >> 8;
    const signed = Uint8Array.from([...v2, ...new Array<number>(13).fill(0xaa)]);
    signed[2] = 1;
    const crcSigned = crcAccumulate(Uint8Array.of(HEARTBEAT.crcExtra), 0, 1, crcAccumulate(signed, 1, 10 + (signed[1] ?? 0)));
    signed[10 + (signed[1] ?? 0)] = crcSigned & 0xff;
    signed[11 + (signed[1] ?? 0)] = crcSigned >> 8;
    const out = createMavParser([HEARTBEAT]).push(Uint8Array.from([...v1, ...signed, ...v2]));
    expect(out).toHaveLength(3);
    expect(out[0]?.header.sequence).toBe(3);
    expect(decodePayload(HEARTBEAT, out[1]?.payload ?? new Uint8Array(0))).toMatchObject({ type: 2, base_mode: 128 });
  });

  it('consumes and counts a v2 frame with an unsupported incompat flag', () => {
    const odd = encodeFrame(HEARTBEAT, { type: 2 }, HEADER).slice();
    odd[2] = 2;
    const parser = createMavParser(specs);
    expect(parser.push(Uint8Array.from([...odd, ...control(9)])).map((m) => m.id)).toEqual([93]);
    expect(parser.stats.rejected).toBe(1);
  });

  it('waits for the rest of a partial frame and reports nothing for an empty chunk', () => {
    const frame = control(1);
    const parser = createMavParser(specs);
    expect(parser.push(frame.subarray(0, 5))).toEqual([]);
    expect(parser.push(new Uint8Array(0))).toEqual([]);
    expect(parser.push(frame.subarray(5))).toHaveLength(1);
  });
});
