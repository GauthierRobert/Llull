/** RV-M7 host end to end: a broker source bound over POST /command, a fake broker publishing, sample_live_values answering with value and colour. */

import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { app } from '../src/index';
import { _resetHistory } from '../src/live/commandBus';
import { _resetLiveDoc } from '../src/live/liveDocument';
import { installSeriesBackend } from '../src/series/install';
import { createSeriesStore } from '../src/series/store';
import { getTimeSeriesPort } from '@core/geometry/timeSeries';
import { startFakeBroker, waitFor, type FakeBroker } from './fakeMqttBroker';

interface Body {
  isError: boolean;
  summary: string;
  affected: string[];
  data?: { rows?: Array<{ entityId: string; value: number | null; colour: string | null; tag: string }>; key?: string };
  error?: { code: string };
}

let broker: FakeBroker | null = null;
let uninstall: (() => void) | null = null;
let dir = '';

beforeEach(() => {
  _resetLiveDoc();
  _resetHistory();
  dir = mkdtempSync(path.join(tmpdir(), 'llull-twin-'));
  uninstall = installSeriesBackend(createSeriesStore(dir), {
    subscriber: { keepAliveSeconds: 1, backoffMs: { initial: 20, max: 80 } },
  }).uninstall;
});

afterEach(async () => {
  uninstall?.();
  await broker?.close();
  broker = null;
  rmSync(dir, { recursive: true, force: true });
});

const command = async (name: string, params: unknown): Promise<Body> =>
  (await request(app).post('/command').send({ name, params })).body as Body;

describe('digital twin on the backend', () => {
  it('binds a broker source, receives a published value and answers sample_live_values with its colour', async () => {
    broker = await startFakeBroker();
    const box = await command('add_box', { size: [1, 1, 1] });
    const boxId = box.affected[0] as string;
    await command('set_entity_name', { id: boxId, tags: ['plant/p1'] });
    const bound = await command('bind_data_source', {
      id: 'mq',
      kind: 'broker',
      broker: { host: 'localhost', port: broker.port, topics: ['plant/#'], payload: 'number' },
    });
    expect(bound.isError).toBe(false);
    await waitFor(() => broker?.subscribed().length === 1);
    expect((await command('set_tag_binding', { id: 'b1', sourceId: 'mq', tag: 'plant/p1' })).isError).toBe(false);
    expect(
      (
        await command('colour_by_live_value', {
          id: 'map',
          stops: [
            { value: 0, colour: '#0000ff' },
            { value: 100, colour: '#ff0000' },
          ],
        })
      ).isError,
    ).toBe(false);
    const before = await command('sample_live_values', {});
    expect(before.data?.rows?.[0]).toMatchObject({ entityId: boxId, value: null });
    broker.publish('plant/p1', '100');
    let rows: NonNullable<Body['data']>['rows'];
    for (let i = 0; i < 200; i++) {
      rows = (await command('sample_live_values', {})).data?.rows;
      if (rows?.[0]?.value === 100) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(rows?.[0]).toMatchObject({ entityId: boxId, value: 100, colour: '#ff0000' });
    const frozen = await command('snapshot_live_data', { id: 'mq' });
    expect(frozen.isError).toBe(false);
    expect(createSeriesStore(dir).read(frozen.data?.key as string)?.tags[0]?.tag).toBe('plant/p1');
  });

  it('disconnects when the source is removed and refuses a non-local broker over the wire', async () => {
    broker = await startFakeBroker();
    const remote = await command('bind_data_source', { kind: 'broker', broker: { host: 'broker.example.com', port: 1883, topics: ['a'] } });
    expect(remote.error?.code).toBe('TWIN_BROKER_NOT_LOCAL');
    await command('bind_data_source', {
      id: 'mq',
      kind: 'broker',
      broker: { host: '127.0.0.1', port: broker.port, topics: ['a'], payload: 'number' },
    });
    await waitFor(() => broker?.subscribed().length === 1);
    await command('remove_data_source', { id: 'mq' });
    expect(getTimeSeriesPort()?.live('mq')).toBeNull();
    uninstall?.();
    uninstall = null;
    expect(getTimeSeriesPort()).toBeNull();
  });
});
