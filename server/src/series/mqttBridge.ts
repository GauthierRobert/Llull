/**
 * The broker bridge (RV1 RV-M7): every broker data source of the live document gets a local MQTT subscriber that fills a ring buffer;
 * `live(sourceId)` of the series port reads it. `reconcile(doc)` after each document change connects new sources, reconnects a changed
 * subscription and disconnects removed ones. Times are the host clock at arrival, or the payload's `t` for json payloads.
 */

import type { CadDocument } from '@core/model/types';
import type { DataSource } from '@core/model/twin';
import { parseDataTime } from '@lib/dataTime';
import { isRecord } from '@lib/isRecord';
import type { SeriesSamples } from '@lib/seriesCodec';
import { localBrokerHost, startMqttSubscriber, type MqttSubscriber, type MqttSubscriberOptions } from './mqttClient';
import { createSeriesBuffer, type SeriesBuffer } from './seriesBuffer';

type BrokerSpec = NonNullable<DataSource['broker']>;

export interface MqttBridge {
  reconcile(doc: CadDocument): void;
  /** The buffer of a bound broker source (kept while the broker is down), null when no such source is bound. */
  live(sourceId: string): SeriesSamples | null;
  /** Whether the source's subscriber currently holds a broker connection. */
  connected(sourceId: string): boolean;
  close(): void;
}

export interface MqttBridgeOptions {
  readonly now?: () => number;
  readonly subscriber?: Pick<MqttSubscriberOptions, 'keepAliveSeconds' | 'backoffMs'>;
  readonly maxSamples?: number;
}

interface Live {
  readonly signature: string;
  readonly buffer: SeriesBuffer;
  readonly subscriber: MqttSubscriber;
}

const decoder = new TextDecoder('utf-8', { fatal: false });
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** The sample of one message, or null when the payload is not what the source promised. */
export function samplePayload(payload: Uint8Array, mode: 'number' | 'json', arrival: number): { t: number; v: number } | null {
  const text = decoder.decode(payload).trim();
  if (mode === 'number') return NUMBER.test(text) ? { t: arrival, v: Number(text) } : null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed['v'] !== 'number') return null;
  const t = parsed['t'] === undefined ? arrival : parseDataTime(parsed['t']);
  return t === null ? null : { t, v: parsed['v'] };
}

const signatureOf = (broker: BrokerSpec): string => JSON.stringify([broker.host, broker.port, broker.topics, broker.payload]);

export function createMqttBridge(options: MqttBridgeOptions = {}): MqttBridge {
  const now = options.now ?? Date.now;
  const running = new Map<string, Live>();

  const stop = (id: string): void => {
    running.get(id)?.subscriber.close();
    running.delete(id);
  };

  const start = (id: string, broker: BrokerSpec): void => {
    const buffer = createSeriesBuffer(
      now,
      options.maxSamples === undefined ? undefined : { maxSamples: options.maxSamples, maxAgeMs: 24 * 3600_000 },
    );
    const subscriber = startMqttSubscriber({
      host: broker.host,
      port: broker.port,
      topics: broker.topics,
      ...options.subscriber,
      onMessage: (topic, payload) => {
        const sample = samplePayload(payload, broker.payload, now());
        if (sample !== null) buffer.push(topic, sample.t, sample.v);
      },
    });
    running.set(id, { signature: signatureOf(broker), buffer, subscriber });
  };

  return {
    reconcile(doc) {
      const wanted = new Map<string, BrokerSpec>();
      for (const [id, source] of Object.entries(doc.twin?.sources ?? {}))
        if (source.kind === 'broker' && source.broker !== undefined && localBrokerHost(source.broker.host) !== null)
          wanted.set(id, source.broker);
      for (const id of [...running.keys()])
        if (!wanted.has(id) || running.get(id)?.signature !== signatureOf(wanted.get(id) as BrokerSpec)) stop(id);
      for (const [id, broker] of wanted)
        if (!running.has(id))
          try {
            start(id, broker);
          } catch (error) {
            console.warn(`[series] broker source ${id} not started:`, error);
          }
    },
    live: (sourceId) => running.get(sourceId)?.buffer.samples() ?? null,
    connected: (sourceId) => running.get(sourceId)?.subscriber.connected() ?? false,
    close() {
      for (const id of [...running.keys()]) stop(id);
    },
  };
}
