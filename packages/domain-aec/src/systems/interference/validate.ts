/** Load validation of `doc.systems.interference` (schema-first, plugins/sliceSchema); dangling object ids are kept, not dropped. */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { ASPECTS, ASPECT_SETTINGS, RECORD_ACTIONS, RECORD_STATES, SEVERITIES, classPairKey } from './model';
import { recordKey } from './severity';

const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_ID = 512;

const keyOk = (key: string): boolean => !RESERVED.has(key);
const objectId = z.string().min(1).max(MAX_ID);
const aspect = z.enum(ASPECTS);

const recordSchema = z
  .strictObject({
    id: z
      .string()
      .min(1)
      .max(MAX_ID * 3),
    pair: z.tuple([objectId, objectId]),
    aspects: z.tuple([aspect, aspect]),
    severity: z.enum(SEVERITIES),
    state: z.enum(RECORD_STATES),
    action: z.enum(RECORD_ACTIONS),
    reason: z.string().optional(),
    firstStep: z.number().int().min(0),
    lastStep: z.number().int().min(0),
  })
  .superRefine((record, context) => {
    if (record.pair[0] > record.pair[1]) context.addIssue({ code: 'custom', path: ['pair'], message: 'ids must be sorted' });
    if (ASPECTS.indexOf(record.aspects[0]) > ASPECTS.indexOf(record.aspects[1]))
      context.addIssue({ code: 'custom', path: ['aspects'], message: 'aspects must be in ASPECTS order' });
    if (record.id !== recordKey(record.pair, record.aspects))
      context.addIssue({ code: 'custom', path: ['id'], message: 'must equal the key <lowId>|<highId>|<aspectA>/<aspectB>' });
    if (record.action === 'none' && (record.reason ?? '').trim() === '')
      context.addIssue({ code: 'custom', path: ['reason'], message: 'required when the action is none' });
    if (record.firstStep > record.lastStep) context.addIssue({ code: 'custom', path: ['lastStep'], message: 'must not precede firstStep' });
  });

const clearanceKey = (key: string): boolean => {
  const [a, b, extra] = key.split('/');
  return (
    a !== undefined &&
    b !== undefined &&
    extra === undefined &&
    /^[A-Za-z]+$/.test(a) &&
    /^[A-Za-z]+$/.test(b) &&
    classPairKey(a, b) === key
  );
};

const sliceSchema = z
  .strictObject({
    version: z.literal(1),
    aspects: z.strictObject(
      Object.fromEntries(ASPECTS.map((name) => [name, z.enum(ASPECT_SETTINGS)])) as Record<
        (typeof ASPECTS)[number],
        z.ZodEnum<{ required: 'required'; optional: 'optional'; off: 'off' }>
      >,
    ),
    clearanceMm: z.record(z.string(), z.number().positive().finite()),
    localCheck: z.boolean(),
    records: z.record(z.string(), recordSchema),
    lastRunStep: z.number().int().min(0).nullable(),
  })
  .superRefine((slice, context) => {
    for (const key of Object.keys(slice.clearanceMm))
      if (!clearanceKey(key))
        context.addIssue({
          code: 'custom',
          path: ['clearanceMm', key],
          message: 'key must be "<classA>/<classB>" with the classes sorted',
        });
    for (const [key, record] of Object.entries(slice.records)) {
      if (!keyOk(key)) context.addIssue({ code: 'custom', path: ['records', key], message: 'reserved key' });
      if (record.id !== key) context.addIssue({ code: 'custom', path: ['records', key, 'id'], message: 'must equal its key' });
    }
  });

/** Own keys of the raw `records` map that are reserved names (checked before zod, which may not carry such a key through). */
function reservedKeyErrors(raw: unknown): string[] {
  const records = typeof raw === 'object' && raw !== null ? (raw as { records?: unknown }).records : undefined;
  if (typeof records !== 'object' || records === null) return [];
  return Object.keys(records)
    .filter((key) => !keyOk(key))
    .map((key) => `systems.interference.records.${key}: reserved key`);
}

/** Errors of the raw slice `systems.interference` (`undefined` = absent = valid), each prefixed with its path. */
export const interferenceSliceErrors = (raw: unknown): string[] =>
  raw === undefined ? [] : [...reservedKeyErrors(raw), ...sliceSchemaErrors(sliceSchema, raw, 'systems.interference')];
