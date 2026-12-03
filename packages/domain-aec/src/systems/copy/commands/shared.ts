/** What the copy and mirror commands share: the result data, the summary, and the parameter schemas of the common fields. */

import { z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { refuseCopy } from '../codes';
import type { CopyFailure, CopyRun } from '../engine';
import { getCopy, withCopy, type CopyLink } from '../model';
import { copyBehaviour, kindOfKey } from '../registry';
import type { TransformSpec } from '../transform';

export const MAX_COPY_OBJECTS = 5000;
export const MAX_MAP_ENTRIES = 5000;

export const objectIdsParam = z
  .array(z.string().min(1))
  .min(1)
  .max(MAX_COPY_OBJECTS)
  .describe(
    'The objects to copy: ids or tags of equipment, routed lines (line number: its runs come with it) and runs, supports, trapezes, steel members, trays, footings, spaces, fireproofing records, provisions, duct / containment runs. ' +
      'The set is closed automatically: the runs BETWEEN copied equipment, the supports and fittings on copied runs, the spaces attached to copied objects, the foundation, service ports and plant object of copied equipment come along; connections that leave the set are reported in data.openConnections.',
  );

/** The same, for the export gate: an empty list reaches the command (the export gate is checked first) and is refused there. */
export const exportObjectIdsParam = z
  .array(z.string().min(1))
  .max(MAX_COPY_OBJECTS)
  .describe(
    'The objects to copy: ids or tags of equipment, routed lines (line number: its runs come with it) and runs, supports, trapezes, steel members, trays, footings, spaces, fireproofing records, provisions, duct / containment runs. ' +
      'The set is closed automatically: the runs BETWEEN copied equipment, the supports and fittings on copied runs, the spaces attached to copied objects, the foundation, service ports and plant object of copied equipment come along; connections that leave the set are reported in data.openConnections.',
  );

export const tagMapParam = z
  .record(z.string(), z.string())
  .optional()
  .describe(
    'New tag per old tag or id, e.g. { "P-101": "P-103" } (equipment tag, line number, support / member mark, space name). Unlisted objects get the naming rule of their class, else the next free tag.',
  );

export const specMapParam = z
  .record(z.string(), z.string())
  .optional()
  .describe(
    'Pipe spec id -> pipe spec id applied to the copied lines before they derive, e.g. { "CS150": "CS150-MIR" }. Unlisted specs are kept.',
  );

export function refusal(doc: CadDocument, command: string, failure: CopyFailure): CommandResult {
  return refuseCopy(doc, command, failure.code, failure.message, failure.ids, failure.paths);
}

/** The result of a successful run: new document, summary with counts, data with the mapping, open connections and what was not mirrored. */
export function resultOf(command: string, doc: CadDocument, run: CopyRun, extra: Record<string, unknown> = {}): CommandResult {
  const byKind = new Map<string, number>();
  for (const item of run.created) byKind.set(item.kind, (byKind.get(item.kind) ?? 0) + 1);
  const counts = [...byKind].map(([kind, count]) => `${count} ${kind}`).join(', ');
  const tags = run.newTags.length === 0 ? '' : ` as ${run.newTags.slice(0, 6).join(', ')}${run.newTags.length > 6 ? ', ...' : ''}`;
  const open = run.openConnections.length;
  const parts = [
    `${command}: copied ${run.created.length} object(s) (${counts})${tags}`,
    open === 0 ? 'no connection leaves the set' : `${open} connection(s) leave the set`,
    ...(run.notMirrored.length === 0
      ? []
      : [
          `${run.notMirrored.length} not mirrorable (${run.notMirrored
            .slice(0, 3)
            .map((item) => `${item.object}: ${item.handled}`)
            .join(', ')})`,
        ]),
    ...(run.skipped.length === 0 ? [] : [`${run.skipped.length} skipped`]),
    ...(run.warnings.length === 0 ? [] : [`${run.warnings.length} warning(s)`]),
  ];
  const newIds = [...new Set(run.created.map((item) => item.id))];
  return {
    document: doc,
    summary: `${parts.join('; ')}.`,
    affected: newIds,
    data: {
      created: run.created,
      newIds,
      newTags: run.newTags,
      mapping: [...run.mapped].map(([from, to]) => ({ from, to })),
      openConnections: run.openConnections,
      libraryReferences: run.libraryReferences,
      notMirrored: run.notMirrored,
      skipped: run.skipped,
      warnings: run.warnings,
      set: run.set.map((key) => ({ kind: kindOfKey(key), key })),
      ...extra,
    },
  };
}

/** The link records of the linked copy: one per created object whose behaviour can follow its source. */
export function withLinks(
  doc: CadDocument,
  source: CadDocument,
  run: CopyRun,
  spec: TransformSpec,
): { document: CadDocument; links: CopyLink[] } {
  const links: CopyLink[] = [];
  for (const item of run.created) {
    const signature = copyBehaviour(item.kind)?.link?.signature(source, item.from);
    if (signature === undefined) continue;
    links.push({
      id: item.id,
      kind: item.kind,
      transform: spec,
      sourceId: item.from,
      replicaId: item.id,
      flip: run.flips.get(item.id) ?? null,
      signature,
    });
  }
  if (links.length === 0) return { document: doc, links };
  const slice = getCopy(doc);
  return {
    document: withCopy(doc, {
      ...slice,
      links: { ...slice.links, ...Object.fromEntries(links.map((link) => [link.id, link])) },
      linkOrder: [...slice.linkOrder, ...links.map((link) => link.id)],
    }),
    links,
  };
}
