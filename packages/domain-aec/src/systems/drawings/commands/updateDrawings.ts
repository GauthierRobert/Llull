/** `update_drawings` (FR-S3P-37): regenerate the out-of-date drawings with revision clouds around what changed; the others stay byte-identical. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseDrawings } from '../codes';
import { draw, stamp } from '../generate';
import { getDrawings, withDrawings, type DrawingRecord } from '../model';
import { buildCatalog } from '../read';
import { filterDrawings, selectDrawings } from './selectDrawings';
import { cloudsFor, sourceOf, stateOf } from './state';
import { unitsRefusal } from './shared';

/**
 * @affects systems.drawings.drawings[out-of-date ids] (regenerated: content hash, svg hash, objects, clouds, revision + 1); other drawings untouched (same record)
 * @invariant a drawing is regenerated only when its content hash differs; revision clouds are the old and new bounds of each added / removed / changed object grown by 200 mm, overlapping ones merged, and replace the clouds of the previous revision; a drawing whose source is gone is skipped, never deleted
 * @failure non-mm document -> DRW_UNITS_UNSUPPORTED; unknown drawing -> DRW_DRAWING_UNKNOWN; unknown volumes / viewStyles filter -> DRW_VOLUME_UNKNOWN / DRW_STYLE_UNKNOWN; nothing out of date -> unchanged document, data.regenerated empty
 */
export const updateDrawings = defineCommand({
  name: 'update_drawings',
  description:
    'Regenerate the out-of-date drawings (see refresh_drawings) and only those: each gets revision + 1, new content / svg hashes and revision clouds (red scalloped outlines) around the projected bounds of the objects that were added, removed or moved or changed (overlapping clouds are merged). ' +
    'Up-to-date drawings are not touched and stay byte-identical. This is the batch update: with no drawingIds every drawing is checked and every out-of-date one regenerated in one command; drawingIds (ids or names), volumes (drawings of those drawing volumes) and viewStyles narrow the batch. A drawing whose volume or object is gone is skipped (listed in data.skipped). ' +
    'data = { regenerated: [{ id, name, volume, revision, revisionClouds, changedObjects, droppedKeyPlanVolumes (key plan volumes that no longer exist), svgSha256 }], skipped: [{ id, name, reason }], unchanged }.',
  params: z.object({
    drawingIds: z.array(z.string().min(1)).describe('Drawing ids or names to update (default all).').optional(),
    volumes: z.array(z.string().min(1)).describe('Batch filter: only drawings made for these drawing volumes (ids or names).').optional(),
    viewStyles: z.array(z.string().min(1)).describe('Batch filter: only drawings that use these view styles.').optional(),
  }),
  run: (doc, { drawingIds, volumes, viewStyles }, ctx): CommandResult => {
    const refused = unitsRefusal(doc, 'update_drawings');
    if (refused !== null) return refused;
    const selected = selectDrawings(doc, drawingIds);
    if ('unknown' in selected)
      return refuseDrawings(
        doc,
        'update_drawings',
        'DRW_DRAWING_UNKNOWN',
        `no drawing "${selected.unknown}"`,
        [selected.unknown],
        ['drawingIds'],
      );
    const catalog = buildCatalog(doc);
    const filtered = filterDrawings(doc, selected.drawings, volumes, viewStyles);
    if ('unknownVolume' in filtered)
      return refuseDrawings(
        doc,
        'update_drawings',
        'DRW_VOLUME_UNKNOWN',
        `no space "${filtered.unknownVolume}"`,
        [filtered.unknownVolume],
        ['volumes'],
      );
    if ('unknownStyle' in filtered)
      return refuseDrawings(
        doc,
        'update_drawings',
        'DRW_STYLE_UNKNOWN',
        `no view style "${filtered.unknownStyle}"`,
        [filtered.unknownStyle],
        ['viewStyles'],
      );
    const targets = filtered.drawings;
    const replaced: Record<string, DrawingRecord> = {};
    const regenerated: Record<string, unknown>[] = [];
    const skipped: Record<string, unknown>[] = [];
    let unchanged = 0;
    for (const record of targets) {
      const state = stateOf(doc, record, catalog);
      if (state.state === 'source_missing') {
        skipped.push({ id: record.id, name: record.name, code: state.missing.code, reason: state.missing.missing });
        continue;
      }
      if (state.state === 'current') {
        unchanged += 1;
        continue;
      }
      const clouds = cloudsFor(record.objects, state.read.stamps, state.changed);
      const next: DrawingRecord = { ...record, revision: record.revision + 1, clouds };
      const stamped = stamp(next, draw(doc, { ...state.read, record: next }, ctx?.hiddenLines));
      replaced[record.id] = stamped;
      regenerated.push({
        id: record.id,
        name: record.name,
        volume: sourceOf(doc, record),
        revision: stamped.revision,
        revisionClouds: clouds.length,
        changedObjects: state.changed,
        droppedKeyPlanVolumes: state.read.keyPlanDropped,
        svgSha256: stamped.svgHash,
      });
    }
    const data = { regenerated, skipped, unchanged };
    if (regenerated.length === 0)
      return {
        document: doc,
        summary: `update_drawings: nothing to regenerate (${unchanged} up to date${skipped.length === 0 ? '' : `, ${skipped.length} skipped for a missing source`}).`,
        affected: [],
        data,
      };
    const slice = getDrawings(doc);
    return {
      document: withDrawings(doc, { ...slice, drawings: { ...slice.drawings, ...replaced } }),
      summary:
        `update_drawings: regenerated ${regenerated.length} drawing(s): ${regenerated.map((row) => `${String(row['name'])} rev ${String(row['revision'])} (${String(row['revisionClouds'])} revision cloud(s))`).join(', ')}; ${unchanged} unchanged` +
        `${skipped.length === 0 ? '' : `; ${skipped.length} skipped for a missing source`}.`,
      affected: Object.keys(replaced),
      data,
    };
  },
});
