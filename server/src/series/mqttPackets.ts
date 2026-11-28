/**
 * MQTT 3.1.1 packets of a subscriber (OASIS MQTT 3.1.1): the encoders it sends and a streaming reader for what the broker sends.
 * @invariant the reader never buffers a packet above MAX_PACKET_BYTES and throws MqttProtocolError on anything malformed (the caller drops the connection)
 */

import { powInt } from '@lib/powInt';

export const MAX_PACKET_BYTES = 1024 * 1024;

export class MqttProtocolError extends Error {}

export type MqttPacket =
  | { readonly type: 'connack'; readonly returnCode: number }
  | { readonly type: 'suback'; readonly packetId: number; readonly codes: ReadonlyArray<number> }
  | { readonly type: 'publish'; readonly topic: string; readonly payload: Uint8Array; readonly qos: 0 | 1; readonly packetId: number }
  | { readonly type: 'pingresp' }
  | { readonly type: 'other'; readonly code: number };

const encoder = new TextEncoder();
const strictDecoder = new TextDecoder('utf-8', { fatal: true });

/** Remaining Length varint (1 to 4 bytes). */
function varint(length: number): number[] {
  const out: number[] = [];
  let rest = length;
  do {
    const digit = rest % 128;
    rest = Math.floor(rest / 128);
    out.push(rest > 0 ? digit | 128 : digit);
  } while (rest > 0);
  return out;
}

const text = (value: string): number[] => {
  const bytes = encoder.encode(value);
  if (bytes.length > 0xffff) throw new MqttProtocolError('string longer than 65535 bytes');
  return [bytes.length >> 8, bytes.length & 255, ...bytes];
};

const frame = (first: number, body: number[]): Buffer => Buffer.from([first, ...varint(body.length), ...body]);

/** CONNECT: clean session, no will, no credentials. */
export const connectPacket = (clientId: string, keepAliveSeconds: number): Buffer =>
  frame(0x10, [...text('MQTT'), 4, 0x02, keepAliveSeconds >> 8, keepAliveSeconds & 255, ...text(clientId)]);

/** SUBSCRIBE to each filter at the maximum QoS 1. */
export const subscribePacket = (packetId: number, filters: ReadonlyArray<string>): Buffer =>
  frame(0x82, [packetId >> 8, packetId & 255, ...filters.flatMap((filter) => [...text(filter), 1])]);

export const pubackPacket = (packetId: number): Buffer => Buffer.from([0x40, 2, packetId >> 8, packetId & 255]);
export const pingreqPacket = (): Buffer => Buffer.from([0xc0, 0]);
export const disconnectPacket = (): Buffer => Buffer.from([0xe0, 0]);

function parsePublish(flags: number, body: Buffer): MqttPacket {
  const qos = (flags >> 1) & 3;
  if (qos > 1) throw new MqttProtocolError(`PUBLISH with QoS ${qos} (subscribed at most QoS 1)`);
  if (body.length < 2) throw new MqttProtocolError('PUBLISH shorter than its topic length');
  const topicLength = body.readUInt16BE(0);
  const idAt = 2 + topicLength;
  const payloadAt = idAt + (qos === 1 ? 2 : 0);
  if (payloadAt > body.length) throw new MqttProtocolError('PUBLISH topic or packet id overruns the packet');
  let topic: string;
  try {
    topic = strictDecoder.decode(body.subarray(2, idAt));
  } catch {
    throw new MqttProtocolError('PUBLISH topic is not UTF-8');
  }
  if (topic === '' || topic.includes('\0')) throw new MqttProtocolError('PUBLISH topic is empty or holds a NUL');
  return {
    type: 'publish',
    topic,
    payload: Uint8Array.from(body.subarray(payloadAt)),
    qos: qos === 1 ? 1 : 0,
    packetId: qos === 1 ? body.readUInt16BE(idAt) : 0,
  };
}

function parsePacket(first: number, body: Buffer): MqttPacket {
  const code = first >> 4;
  const flags = first & 15;
  switch (code) {
    case 2:
      if (body.length !== 2) throw new MqttProtocolError('CONNACK is not 2 bytes');
      return { type: 'connack', returnCode: body[1] as number };
    case 3:
      return parsePublish(flags, body);
    case 9:
      if (body.length < 3) throw new MqttProtocolError('SUBACK without a return code');
      return { type: 'suback', packetId: body.readUInt16BE(0), codes: [...body.subarray(2)] };
    case 13:
      if (body.length !== 0) throw new MqttProtocolError('PINGRESP with a body');
      return { type: 'pingresp' };
    case 0:
    case 15:
      throw new MqttProtocolError(`reserved packet type ${code}`);
    default:
      return { type: 'other', code };
  }
}

/** Incremental packet reader: `push` bytes as they arrive, get the complete packets. */
export class PacketReader {
  private pending: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): MqttPacket[] {
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    const packets: MqttPacket[] = [];
    for (;;) {
      const header = this.header();
      if (header === null || this.pending.length < header.start + header.length) break;
      const body = this.pending.subarray(header.start, header.start + header.length);
      packets.push(parsePacket(this.pending[0] as number, body));
      this.pending = this.pending.subarray(header.start + header.length);
    }
    return packets;
  }

  /** Where the body starts and how long it is, null while the fixed header is incomplete. */
  private header(): { start: number; length: number } | null {
    let length = 0;
    for (let i = 1; i <= 4; i++) {
      const byte = this.pending[i];
      if (byte === undefined) return null;
      length += (byte & 127) * powInt(128, i - 1);
      if (length > MAX_PACKET_BYTES) throw new MqttProtocolError(`packet larger than ${MAX_PACKET_BYTES} bytes`);
      if ((byte & 128) === 0) return { start: i + 1, length };
    }
    throw new MqttProtocolError('Remaining Length longer than 4 bytes');
  }
}
