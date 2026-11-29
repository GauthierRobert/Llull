/** bind_data_source (RV1 RV-M7): a local data file (CSV, JSON lines) or a local broker becomes a data source of the document. */

import type { BrokerHost, DataSource } from '../../model/twin';
import { BROKER_HOSTS } from '../../model/twin';
import { nextId } from '../../lib/id';
import { defineCommand, z } from '../schema';
import { batchExtras, recordedBatch, sourceText, storeText } from './sourceBatch';
import { isResult, isTwinId, refuse, storeOf, tagLines, twinOf, withTwin } from './twinModel';

const columnsSchema = z.object({
  time: z.string().optional().describe('Name of the time column / JSON key. Default "time".'),
  tag: z
    .string()
    .optional()
    .describe('Long format: name of the column / key holding the tag name; give it together with `value`. Omit both for wide format.'),
  value: z.string().optional().describe('Long format: name of the column / key holding the numeric value; give it together with `tag`.'),
});

const brokerSchema = z.object({
  host: z
    .string()
    .describe('Broker host; only this machine is allowed: "localhost", "127.0.0.1" or "::1" (anything else is TWIN_BROKER_NOT_LOCAL).'),
  port: z.number().int().min(1).max(65535).describe('Broker TCP port (MQTT 3.1.1), e.g. 1883.'),
  topics: z.array(z.string()).min(1).describe('Topics to subscribe to; MQTT wildcards are allowed.'),
  payload: z
    .enum(['number', 'json'])
    .optional()
    .describe(
      '"number": the payload is a number and the topic is the tag; "json": the payload is a JSON object read with `columns`. Default "json".',
    ),
});

const normalHost = (host: string): string =>
  host
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, '$1');

/**
 * @affects adds 1 data source to doc.twin (affected: [sourceId], id `src-<step>.<k>` unless `id` is given); file sources store one series batch
 * @invariant times are ISO-8601 with an explicit offset or epoch ms; the batch key is the sha256 of the encoded samples (replay recomputes it)
 * @failure TWIN_STORE_UNAVAILABLE | TWIN_ASSET_UNAVAILABLE | TWIN_PARSE | TWIN_LIMIT | TWIN_TIME_INVALID | TWIN_BROKER_NOT_LOCAL | TWIN_ID_INVALID | TWIN_ID_EXISTS | TWIN_PARAMS_INVALID -> no-op
 */
export const bindDataSource = defineCommand({
  name: 'bind_data_source',
  description:
    'Add a digital-twin data source: a local data file (the CLI `file=<path>` stores it, up to 32 MiB, and fills `fileKey`; `text` holds small inline data, up to 1 MiB) or a LOCAL MQTT broker (no cloud). ' +
    'Formats: "csv" (RFC 4180, header row) or "jsonl" (one JSON object per line). Long format: give `columns.tag` and `columns.value` (one row per sample); ' +
    'wide format (omit both): every other numeric column / numeric key is a tag. Times (`columns.time`, default "time") are ISO-8601 WITH an explicit offset ' +
    '(2026-11-28T10:00:00Z, +01:00) or epoch milliseconds; local times without offset are refused (TWIN_TIME_INVALID/TWIN_PARSE). Limits: 32 MiB, 5,000,000 samples ' +
    "per source (TWIN_LIMIT). Samples are stored in the machine's series store, the document keeps only keys and per-tag statistics (count, from, to, min, max); " +
    'without a store the command refuses TWIN_STORE_UNAVAILABLE. kind "broker" records the subscription (`broker` host must be localhost, 127.0.0.1 or ::1, else ' +
    'TWIN_BROKER_NOT_LOCAL) with no data; the host fills its live buffer, freeze it with snapshot_live_data. Returns the source id in affected[0] and ' +
    'data { id, tags [{ tag, count, fromMs, toMs, min, max }] } ; the summary lists every tag. Next: set_tag_binding, colour_by_live_value.',
  params: z.object({
    id: z
      .string()
      .optional()
      .describe(
        'Source id (letters, digits, _ . -; at most 64). Default: a generated src-<step>.<k>. An existing id is TWIN_ID_EXISTS (use refresh_data_source).',
      ),
    name: z.string().optional().describe('Display name. Default: the id.'),
    kind: z
      .enum(['file', 'broker'])
      .optional()
      .describe('"file" (default): `text` or `fileKey` holds the samples. "broker": a local MQTT broker, `broker` is required.'),
    format: z
      .enum(['csv', 'jsonl'])
      .optional()
      .describe('Text format of the file, or of broker payloads when payload is json. Default "csv" (file) / "jsonl" (broker).'),
    text: z
      .string()
      .optional()
      .describe('Small inline data (kind "file"; at most 1 MiB, recorded in the document step). Give exactly one of text or fileKey.'),
    fileKey: z
      .string()
      .optional()
      .describe(
        'sha256 (64 lowercase hex) of the file in the mesh asset store (kind "file"; up to 32 MiB; the CLI `file=<path>` stores the file and fills it, so the document keeps 64 hex characters). Give exactly one of text or fileKey.',
      ),
    columns: columnsSchema.optional().describe('Which columns / keys hold time, tag and value. Default { time: "time" } = wide format.'),
    path: z.string().optional().describe('Where the text came from, kept as provenance only.'),
    batch: z
      .string()
      .optional()
      .describe(
        'Set by llull itself in the recorded step (series-store key of the parsed samples, so a replay does not re-read the text). Do not give it.',
      ),
    broker: brokerSchema.optional().describe('Required for kind "broker": the local broker subscription.'),
  }),
  run: (doc, params, ctx) => {
    const command = 'bind_data_source';
    const twin = twinOf(doc);
    const kind = params.kind ?? 'file';
    const id = params.id ?? nextId('src');
    if (!isTwinId(id))
      return refuse(doc, command, 'TWIN_ID_INVALID', `'${id}' is not a valid id`, 'use letters, digits, _ . - (at most 64)', [id]);
    if (Object.hasOwn(twin.sources, id))
      return refuse(
        doc,
        command,
        'TWIN_ID_EXISTS',
        `data source '${id}' already exists`,
        'pick another id, or refresh_data_source to replace its data',
        [id],
      );
    const format = params.format ?? (kind === 'broker' ? 'jsonl' : 'csv');
    const columns = {
      time: params.columns?.time ?? 'time',
      ...(params.columns?.tag === undefined ? {} : { tag: params.columns.tag }),
      ...(params.columns?.value === undefined ? {} : { value: params.columns.value }),
    };
    if ((columns.tag === undefined) !== (columns.value === undefined))
      return refuse(
        doc,
        command,
        'TWIN_PARAMS_INVALID',
        'columns.tag and columns.value are given together or not at all',
        'give both for long format, neither for wide format',
      );
    const base = { id, name: params.name ?? id, kind, format, columns, ...(params.path === undefined ? {} : { path: params.path }) };
    let source: DataSource;
    let summary: string;
    let recorded = {};
    if (kind === 'broker') {
      const broker = params.broker;
      if (broker === undefined)
        return refuse(
          doc,
          command,
          'TWIN_PARAMS_INVALID',
          'kind "broker" needs `broker` { host, port, topics }',
          'pass broker: { host: "localhost", port: 1883, topics: ["plant/#"] }',
        );
      const host = normalHost(broker.host);
      if (!BROKER_HOSTS.some((allowed) => allowed === host))
        return refuse(
          doc,
          command,
          'TWIN_BROKER_NOT_LOCAL',
          `broker host '${broker.host}' is not this machine (llull talks to local brokers only)`,
          'use localhost, 127.0.0.1 or ::1; bridge a remote broker on this machine yourself',
        );
      source = {
        ...base,
        kind,
        broker: { host: host as BrokerHost, port: broker.port, topics: broker.topics, payload: broker.payload ?? 'json' },
        batches: [],
        tags: [],
      };
      summary = `Bound broker source ${id} (${host}:${broker.port}, ${broker.topics.length} topic(s)); no data yet: the host fills its live buffer, snapshot_live_data freezes it.`;
    } else {
      const port = storeOf(doc, command, ctx);
      if (isResult(port)) return port;
      let text = '';
      if (params.batch === undefined) {
        const given = sourceText(doc, command, params, ctx);
        if (isResult(given)) return given;
        text = given;
      }
      const stored =
        params.batch === undefined
          ? storeText(doc, command, port, text, { format, columns })
          : recordedBatch(doc, command, port, params.batch);
      if (isResult(stored)) return stored;
      recorded = batchExtras(stored.key);
      source = { ...base, batches: [stored.key], tags: stored.stats };
      const skipped = stored.skippedColumns.length === 0 ? '' : ` Skipped non-numeric column(s): ${stored.skippedColumns.join(', ')}.`;
      summary = `Bound file source ${id} (${format}): ${stored.stats.length} tag(s), ${stored.count} samples. ${tagLines(stored.stats)}.${skipped}`;
    }
    return {
      document: withTwin(doc, { ...twin, sources: { ...twin.sources, [id]: source } }),
      summary,
      affected: [id],
      data: { id, tags: source.tags },
      ...(kind === 'file' ? { recordExtras: recorded } : {}),
    };
  },
});
