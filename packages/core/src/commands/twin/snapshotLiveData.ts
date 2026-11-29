/** snapshot_live_data (RV1 RV-M7): freeze a broker source's live buffer into a stored batch. */

import { defineCommand, z } from '../schema';
import { isResult, limitRefusal, mergeStats, refuse, statsOf, storeOf, tagLines, totalSamples, twinOf, withTwin } from './twinModel';

/**
 * @affects modifies 1 broker data source (one more batch, merged tag statistics)
 * @invariant the batch holds the host's live buffer as it is when the command runs; the stored key makes the result reproducible from the cache
 * @failure TWIN_SOURCE_UNKNOWN | TWIN_SOURCE_KIND (file) | TWIN_STORE_UNAVAILABLE | TWIN_NO_LIVE_DATA | TWIN_LIMIT -> no-op
 */
export const snapshotLiveData = defineCommand({
  name: 'snapshot_live_data',
  description:
    'Freeze the live buffer of a BROKER data source (what the host received so far) into a stored batch of the source, so the data survives a restart and can ' +
    'be replayed. File sources have no live buffer (TWIN_SOURCE_KIND). Errors: TWIN_SOURCE_UNKNOWN, TWIN_STORE_UNAVAILABLE, TWIN_NO_LIVE_DATA (the broker ' +
    'is not connected or sent nothing), TWIN_LIMIT. Returns the source id in affected[0] and data { id, key, samples, tags }.',
  params: z.object({
    id: z.string().describe('Id of the broker data source (list_data_sources).'),
    key: z
      .string()
      .optional()
      .describe(
        'Set by llull itself in the recorded step (series-store key of the frozen buffer, so a replay never re-reads the live buffer). Do not give it.',
      ),
  }),
  run: (doc, { id, key: recordedKey }, ctx) => {
    const command = 'snapshot_live_data';
    const twin = twinOf(doc);
    const source = Object.hasOwn(twin.sources, id) ? twin.sources[id] : undefined;
    if (source === undefined)
      return refuse(doc, command, 'TWIN_SOURCE_UNKNOWN', `no data source '${id}'`, 'list_data_sources shows the ids', [id]);
    if (source.kind !== 'broker')
      return refuse(
        doc,
        command,
        'TWIN_SOURCE_KIND',
        `'${id}' is a file source: it has no live buffer`,
        'refresh_data_source re-reads a file',
        [id],
      );
    const port = storeOf(doc, command, ctx);
    if (isResult(port)) return port;
    const live = recordedKey === undefined ? port.live(id) : /^[0-9a-f]{64}$/.test(recordedKey) ? port.read(recordedKey) : null;
    const stats = live === null ? [] : statsOf(live);
    if (live === null || stats.length === 0)
      return refuse(
        doc,
        command,
        'TWIN_NO_LIVE_DATA',
        `broker source '${id}' has no live samples (not connected, or nothing received)`,
        'check the broker is running and the topics match (a replay needs the recorded batch in the series store)',
        [id],
      );
    const over = limitRefusal(doc, command, source, totalSamples(stats));
    if (over !== null) return over;
    const key = port.write(live);
    const tags = mergeStats(source.tags, stats);
    const next = { ...source, batches: source.batches.includes(key) ? source.batches : [...source.batches, key], tags };
    return {
      document: withTwin(doc, { ...twin, sources: { ...twin.sources, [id]: next } }),
      summary: `Froze the live buffer of ${id} into batch ${key.slice(0, 12)}: ${totalSamples(stats)} samples. ${tagLines(tags)}.`,
      affected: [id],
      data: { id, key, samples: totalSamples(stats), tags },
      recordExtras: { key },
    };
  },
});
