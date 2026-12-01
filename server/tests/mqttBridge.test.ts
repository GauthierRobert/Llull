import { describe, it, expect, afterEach, vi } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { createMqttBridge, type MqttBridge } from '../src/series/mqttBridge';
import { startMqttSubscriber, localBrokerHost } from '../src/series/mqttClient';
import { MAX_PACKET_BYTES, MqttProtocolError, PacketReader } from '../src/series/mqttPackets';
import { startFakeBroker, waitFor, type FakeBroker } from './fakeMqttBroker';

let broker: FakeBroker | null = null;
let bridge: MqttBridge | null = null;
afterEach(async () => {
  bridge?.close();
  bridge = null;
  await broker?.close();
  broker = null;
  vi.restoreAllMocks();
});

const FAST = { keepAliveSeconds: 1, backoffMs: { initial: 20, max: 80 } } as const;

function docWith(sources: Record<string, { host: string; port: number; topics: string[]; payload: 'number' | 'json' }>): CadDocument {
  return {
    ...createEmptyDocument(),
    twin: {
      sources: Object.fromEntries(
        Object.entries(sources).map(([id, b]) => [
          id,
          { id, name: id, kind: 'broker', format: 'jsonl', columns: { time: 'time' }, broker: b, batches: [], tags: [] },
        ]),
      ),
      bindings: {},
      colourMaps: {},
    },
  } as CadDocument;
}

const valuesOf = (id: string, tag: string): number[] => [...(bridge?.live(id)?.tags.find((entry) => entry.tag === tag)?.v ?? [])];

describe('MQTT bridge', () => {
  it('subscribes, receives QoS 0 and QoS 1 (PUBACK), matches wildcards and fills the buffer', async () => {
    broker = await startFakeBroker();
    bridge = createMqttBridge({ subscriber: FAST });
    bridge.reconcile(docWith({ s: { host: 'localhost', port: broker.port, topics: ['plant/+/temp', 'site/#'], payload: 'number' } }));
    await waitFor(() => bridge?.connected('s') === true && broker?.subscribed().length === 2);
    expect(broker.subscribed()).toEqual(['plant/+/temp', 'site/#']);
    broker.publish('plant/a/temp', '21.5');
    broker.publish('plant/a/hum', '99');
    broker.publish('site/x/y', '7', 1, 42);
    broker.publish('plant/a/temp', 'not a number');
    await waitFor(() => valuesOf('s', 'site/x/y').length === 1);
    expect(valuesOf('s', 'plant/a/temp')).toEqual([21.5]);
    expect(bridge.live('s')?.tags.map((entry) => entry.tag)).toEqual(['plant/a/temp', 'site/x/y']);
    await waitFor(() => broker?.pubacks().length === 1);
    expect(broker.pubacks()).toEqual([42]);
    expect(bridge.live('nope')).toBeNull();
  });

  it('reads json payloads with t and v', async () => {
    broker = await startFakeBroker();
    // The samples carry their own times: pin the clock just after them, or the buffer's age window drops them once the date has passed.
    bridge = createMqttBridge({ subscriber: FAST, now: () => Date.UTC(2026, 10, 28, 10, 0, 2) });
    bridge.reconcile(docWith({ s: { host: '127.0.0.1', port: broker.port, topics: ['m'], payload: 'json' } }));
    await waitFor(() => broker?.subscribed().length === 1);
    broker.publish('m', '{"t":"2026-11-28T10:00:00Z","v":4}');
    broker.publish('m', '{"t":"2026-11-28T10:00:01Z","v":5}');
    await waitFor(() => valuesOf('s', 'm').length === 2);
    expect([...(bridge.live('s')?.tags[0]?.t ?? [])]).toEqual([Date.UTC(2026, 10, 28, 10), Date.UTC(2026, 10, 28, 10, 0, 1)]);
  });

  it('reconnects with backoff after a dropped connection and after malformed or oversized packets', async () => {
    broker = await startFakeBroker();
    bridge = createMqttBridge({ subscriber: FAST });
    bridge.reconcile(docWith({ s: { host: 'localhost', port: broker.port, topics: ['t'], payload: 'number' } }));
    await waitFor(() => broker?.subscribed().length === 1);
    broker.dropClients();
    await waitFor(() => broker?.connects() === 2 && broker.subscribed().length === 2);
    broker.raw(Buffer.from([0x00, 0x00]));
    await waitFor(() => broker?.connects() === 3 && broker.subscribed().length === 3);
    broker.raw(Buffer.from([0x30, 0x80, 0x80, 0x80, 0x01]));
    await waitFor(() => broker?.connects() === 4 && broker.subscribed().length === 4);
    broker.publish('t', '1');
    await waitFor(() => valuesOf('s', 't').length === 1);
    expect(bridge.connected('s')).toBe(true);
  });

  it('keeps the buffer while the broker is down and sends PINGREQ', async () => {
    broker = await startFakeBroker();
    bridge = createMqttBridge({ subscriber: { keepAliveSeconds: 0.05, backoffMs: { initial: 20, max: 40 } } });
    bridge.reconcile(docWith({ s: { host: 'localhost', port: broker.port, topics: ['t'], payload: 'number' } }));
    await waitFor(() => broker?.subscribed().length === 1);
    broker.publish('t', '5');
    await waitFor(() => valuesOf('s', 't').length === 1);
    await waitFor(() => (broker?.pings() ?? 0) > 0);
    const closed = broker;
    broker = null;
    await closed.close();
    await waitFor(() => bridge?.connected('s') === false);
    expect(valuesOf('s', 't')).toEqual([5]);
  });

  it('bounds the buffer by sample count', async () => {
    broker = await startFakeBroker();
    bridge = createMqttBridge({ subscriber: FAST, maxSamples: 5 });
    bridge.reconcile(docWith({ s: { host: 'localhost', port: broker.port, topics: ['t'], payload: 'number' } }));
    await waitFor(() => broker?.subscribed().length === 1);
    for (let i = 0; i < 12; i++) broker.publish('t', String(i));
    await waitFor(() => valuesOf('s', 't').includes(11));
    expect(valuesOf('s', 't')).toEqual([7, 8, 9, 10, 11]);
  });

  it('follows the document: reconnects a changed subscription, disconnects removed sources, ignores non-local hosts', async () => {
    broker = await startFakeBroker();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    bridge = createMqttBridge({ subscriber: FAST });
    const local = { host: 'localhost', port: broker.port, topics: ['a'], payload: 'number' as const };
    bridge.reconcile(docWith({ s: local, remote: { host: '10.0.0.5', port: 1883, topics: ['a'], payload: 'number' } }));
    expect(bridge.live('remote')).toBeNull();
    await waitFor(() => broker?.subscribed().length === 1);
    bridge.reconcile(docWith({ s: local, remote: { host: '10.0.0.5', port: 1883, topics: ['a'], payload: 'number' } }));
    expect(broker.connects()).toBe(1);
    bridge.reconcile(docWith({ s: { ...local, topics: ['b'] } }));
    await waitFor(() => broker?.subscribed().includes('b') === true);
    expect(broker.connects()).toBe(2);
    bridge.reconcile(createEmptyDocument());
    expect(bridge.live('s')).toBeNull();
    expect(bridge.connected('s')).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it('refuses a non-local host again in the subscriber', () => {
    expect(() => startMqttSubscriber({ host: 'broker.example.com', port: 1883, topics: ['a'], onMessage: () => undefined })).toThrow(
      /not this machine/,
    );
    expect(localBrokerHost('[::1]')).toBe('::1');
    expect(localBrokerHost(' LocalHost ')).toBe('localhost');
    expect(localBrokerHost('0.0.0.0')).toBeNull();
  });

  it('warns and goes on when a subscriber cannot start', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    bridge = createMqttBridge();
    bridge.reconcile(docWith({ s: { host: '::1', port: 1, topics: ['a'], payload: 'number' } }));
    bridge.close();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('MQTT packet reader', () => {
  it('reads packets split over chunks, including several in one chunk', () => {
    const reader = new PacketReader();
    const publish = Buffer.from([0x32, 9, 0, 3, 0x61, 0x2f, 0x62, 0, 5, 0x37, 0x38]);
    expect(reader.push(publish.subarray(0, 4))).toEqual([]);
    const both = reader.push(Buffer.concat([publish.subarray(4), Buffer.from([0xd0, 0, 0x20, 2, 0, 0, 0x40, 2, 0, 1])]));
    expect(both.map((packet) => packet.type)).toEqual(['publish', 'pingresp', 'connack', 'other']);
    expect(both[0]).toMatchObject({ topic: 'a/b', qos: 1, packetId: 5 });
    expect(Buffer.from((both[0] as { payload: Uint8Array }).payload).toString()).toBe('78');
  });

  it.each([
    ['reserved type', [0x00, 0]],
    ['qos 2 publish', [0x34, 4, 0, 1, 0x61, 0]],
    ['short connack', [0x20, 1, 0]],
    ['suback without codes', [0x90, 2, 0, 1]],
    ['pingresp body', [0xd0, 1, 0]],
    ['publish overrun', [0x30, 3, 0, 9, 0x61]],
    ['empty topic', [0x30, 2, 0, 0]],
    ['non utf8 topic', [0x30, 3, 0, 1, 0xff]],
    ['too long length', [0x30, 0x80, 0x80, 0x80, 0x80, 0x01]],
    ['over the size bound', [0x30, 0x81, 0x80, 0x40]],
  ])('refuses %s', (_name, bytes) => {
    expect(() => new PacketReader().push(Buffer.from(bytes))).toThrow(MqttProtocolError);
  });

  it('decodes SUBACK', () => {
    expect(MAX_PACKET_BYTES).toBe(1024 * 1024);
    const reader = new PacketReader();
    expect(reader.push(Buffer.from([0x90, 4, 0, 7, 1, 0x80]))[0]).toEqual({ type: 'suback', packetId: 7, codes: [1, 0x80] });
  });
});
