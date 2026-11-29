/** refresh_data_source (RV1 RV-M7): new text for a file source, replacing or extending its stored batches. */

import { defineCommand, z } from '../schema';
import { batchExtras, recordedBatch, sourceText, storeText } from './sourceBatch';
import { isResult, limitRefusal, mergeStats, refuse, storeOf, tagLines, twinOf, withTwin } from './twinModel';

/**
 * @affects modifies 1 data source (batches, tag statistics); bindings keep their tags
 * @failure TWIN_SOURCE_UNKNOWN | TWIN_SOURCE_KIND (broker) | TWIN_STORE_UNAVAILABLE | TWIN_ASSET_UNAVAILABLE | TWIN_PARAMS_INVALID | TWIN_PARSE | TWIN_TIME_INVALID | TWIN_LIMIT -> no-op
 */
export const refreshDataSource = defineCommand({
  name: 'refresh_data_source',
  description:
    'Re-read a FILE data source (bind_data_source kind "file") from new text, with the format and columns it was bound with (the CLI `file=<path>` fills `fileKey`). ' +
    'Default: the new text replaces the stored data. `append` true: the text is added as one more batch (a growing log; at most 5,000,000 samples in all, TWIN_LIMIT). ' +
    'Bindings and colour maps are kept; a bound tag that the new text no longer holds shows as no data. A broker source has no file: TWIN_SOURCE_KIND ' +
    '(use snapshot_live_data). Errors: TWIN_SOURCE_UNKNOWN, TWIN_STORE_UNAVAILABLE, TWIN_ASSET_UNAVAILABLE, TWIN_PARSE (with the line), TWIN_TIME_INVALID, TWIN_LIMIT. ' +
    'Returns the source id in affected[0] and data { id, tags }.',
  params: z.object({
    id: z.string().describe('Id of the file data source (list_data_sources).'),
    text: z
      .string()
      .optional()
      .describe('Small inline data (at most 1 MiB; CSV or JSON lines as the source was bound). Give exactly one of text or fileKey.'),
    fileKey: z
      .string()
      .optional()
      .describe(
        'sha256 (64 hex) of the new file in the mesh asset store (up to 32 MiB; the CLI `file=<path>` fills it). Give exactly one of text or fileKey.',
      ),
    batch: z
      .string()
      .optional()
      .describe(
        'Set by llull itself in the recorded step (series-store key of the parsed samples, so a replay does not re-read the text). Do not give it.',
      ),
    append: z.boolean().optional().describe('true: add the text as a new batch instead of replacing the data. Default false.'),
    path: z.string().optional().describe('Where the text came from (provenance), replacing the stored one.'),
  }),
  run: (doc, { id, text, fileKey, batch, append, path }, ctx) => {
    const command = 'refresh_data_source';
    const twin = twinOf(doc);
    const source = Object.hasOwn(twin.sources, id) ? twin.sources[id] : undefined;
    if (source === undefined)
      return refuse(doc, command, 'TWIN_SOURCE_UNKNOWN', `no data source '${id}'`, 'list_data_sources shows the ids', [id]);
    if (source.kind !== 'file')
      return refuse(
        doc,
        command,
        'TWIN_SOURCE_KIND',
        `'${id}' is a broker source, not a file`,
        'snapshot_live_data freezes its live buffer',
        [id],
      );
    const port = storeOf(doc, command, ctx);
    if (isResult(port)) return port;
    let stored;
    if (batch === undefined) {
      const body = sourceText(doc, command, { text, fileKey }, ctx);
      if (isResult(body)) return body;
      stored = storeText(doc, command, port, body, source);
    } else stored = recordedBatch(doc, command, port, batch);
    if (isResult(stored)) return stored;
    const over = append === true ? limitRefusal(doc, command, source, stored.count) : null;
    if (over !== null) return over;
    const batches = append === true ? [...source.batches, stored.key] : [stored.key];
    const tags = append === true ? mergeStats(source.tags, stored.stats) : stored.stats;
    const next = { ...source, batches, tags, ...(path === undefined ? {} : { path }) };
    return {
      document: withTwin(doc, { ...twin, sources: { ...twin.sources, [id]: next } }),
      summary: `Refreshed data source ${id} (${append === true ? 'appended' : 'replaced'}): ${stored.count} samples read, ${tags.length} tag(s). ${tagLines(tags)}.`,
      affected: [id],
      data: { id, tags },
      recordExtras: batchExtras(stored.key),
    };
  },
});
