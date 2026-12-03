/** Load-time schema of the optional parts of `doc.systems.electrical`: cable marker specs and derived markers, instruments, imported reference data. Bounds are the command bounds (MAX_ELECTRICAL_RECORDS). */

import { z } from '@core/commands/schema';
import { appendAll } from '@lib/appendAll';
import { orderErrors } from '../shared/orderErrors';
import { MARKER_KINDS, MAX_ELECTRICAL_RECORDS, MIN_MARKER_INTERVAL_MM } from './model';

const finite = z.number().finite();
const point = z.tuple([finite, finite, finite]);
const record = <T extends z.ZodType>(value: T): z.ZodRecord<z.ZodString, T> => z.record(z.string(), value);
const side = z.enum(['from', 'to']);

const referenceRows = z.array(z.object({ tag: z.string().min(1), attributes: record(z.string()) })).max(MAX_ELECTRICAL_RECORDS);

export const extraShape = {
  markerSpecs: record(
    z.object({ atEnds: z.boolean(), intervalMm: finite.min(MIN_MARKER_INTERVAL_MM).max(1e9).optional(), atTrayEntries: z.boolean() }),
  ).optional(),
  markers: record(
    z.object({
      id: z.string(),
      cableId: z.string(),
      kind: z.enum(MARKER_KINDS),
      side: side.optional(),
      ordinal: z.number().int().positive(),
      point,
      distanceMm: finite.nonnegative(),
      runId: z.string().optional(),
    }),
  ).optional(),
  markerOrder: z.array(z.string()).max(MAX_ELECTRICAL_RECORDS).optional(),
  instruments: record(
    z.object({
      id: z.string(),
      tag: z.string().min(1),
      loop: z.string().optional(),
      type: z.string().optional(),
      signal: z.string().optional(),
      equipmentId: z.string().optional(),
      lineId: z.string().optional(),
      cableId: z.string().optional(),
      side: side.optional(),
    }),
  ).optional(),
  instrumentOrder: z.array(z.string()).max(MAX_ELECTRICAL_RECORDS).optional(),
  reference: z.object({ source: z.string(), cables: referenceRows, instruments: referenceRows }).optional(),
};

interface Extras {
  readonly cables: Readonly<Record<string, unknown>>;
  readonly markerSpecs?: Readonly<Record<string, unknown>> | undefined;
  readonly markers?: Readonly<Record<string, { readonly id: string; readonly cableId: string }>> | undefined;
  readonly markerOrder?: readonly string[] | undefined;
  readonly instruments?:
    | Readonly<
        Record<
          string,
          {
            readonly id: string;
            readonly tag: string;
            readonly equipmentId?: string | undefined;
            readonly cableId?: string | undefined;
            readonly side?: string | undefined;
          }
        >
      >
    | undefined;
  readonly instrumentOrder?: readonly string[] | undefined;
  readonly reference?:
    | { readonly cables: readonly { readonly tag: string }[]; readonly instruments: readonly { readonly tag: string }[] }
    | undefined;
}

/** Reference errors of the optional parts: order lists, ids of cables, unique instrument tags, a side only with a cable. */
export function extraErrors(slice: Extras, root: string, elements: Readonly<Record<string, unknown>> = {}): string[] {
  const errors = [
    ...orderErrors(root, 'marker', slice.markers ?? {}, slice.markerOrder ?? []),
    ...orderErrors(root, 'instrument', slice.instruments ?? {}, slice.instrumentOrder ?? []),
  ];
  for (const id of Object.keys(slice.markerSpecs ?? {}))
    if (!Object.hasOwn(slice.cables, id)) errors.push(`${root}.markerSpecs.${id}: no such cable`);
  for (const marker of Object.values(slice.markers ?? {}))
    if (!Object.hasOwn(slice.cables, marker.cableId))
      errors.push(`${root}.markers.${marker.id}.cableId: cable ${marker.cableId} does not exist`);
  const tags = new Set<string>();
  for (const instrument of Object.values(slice.instruments ?? {})) {
    if (tags.has(instrument.tag)) errors.push(`${root}.instruments.${instrument.id}.tag: ${instrument.tag} is used twice`);
    tags.add(instrument.tag);
    if (instrument.cableId !== undefined && !Object.hasOwn(slice.cables, instrument.cableId))
      errors.push(`${root}.instruments.${instrument.id}.cableId: cable ${instrument.cableId} does not exist`);
    if ((instrument.side === undefined) !== (instrument.cableId === undefined))
      errors.push(`${root}.instruments.${instrument.id}.side: side and cableId go together`);
  }
  appendAll(errors, endErrors(slice, root, elements));
  for (const kind of ['cables', 'instruments'] as const) {
    const seen = new Set<string>();
    for (const row of slice.reference?.[kind] ?? []) {
      if (seen.has(row.tag)) errors.push(`${root}.reference.${kind}: tag ${row.tag} appears twice`);
      seen.add(row.tag);
    }
  }
  return errors;
}

interface ElementLike {
  readonly id?: unknown;
  readonly category?: unknown;
  readonly mark?: unknown;
}

/** The equipment id a cable end names (an id or a mark), or undefined when it names none present in the document. */
function equipmentIdOf(elements: Readonly<Record<string, unknown>>, label: string): string | undefined {
  const direct = Object.hasOwn(elements, label) ? (elements[label] as ElementLike) : undefined;
  if (direct?.category === 'equipment') return label;
  const found = Object.values(elements).find(
    (element) => (element as ElementLike).category === 'equipment' && (element as ElementLike).mark === label,
  );
  return typeof (found as ElementLike | undefined)?.id === 'string' ? ((found as ElementLike).id as string) : undefined;
}

/** An instrument that terminates a cable end must be on the equipment that end names (the invariant import_instruments checks). */
function endErrors(slice: Extras, root: string, elements: Readonly<Record<string, unknown>>): string[] {
  const errors: string[] = [];
  for (const instrument of Object.values(slice.instruments ?? {})) {
    if (instrument.cableId === undefined || instrument.side === undefined || instrument.equipmentId === undefined) continue;
    const cable = Object.hasOwn(slice.cables, instrument.cableId)
      ? (slice.cables[instrument.cableId] as { from?: { equipment?: string }; to?: { equipment?: string } })
      : undefined;
    const label = cable?.[instrument.side as 'from' | 'to']?.equipment;
    const named = label === undefined ? undefined : equipmentIdOf(elements, label);
    if (named !== undefined && named !== instrument.equipmentId)
      errors.push(
        `${root}.instruments.${instrument.id}: its cable ${instrument.side} end is on ${label}, not on the instrument equipment ${instrument.equipmentId}`,
      );
  }
  return errors;
}
