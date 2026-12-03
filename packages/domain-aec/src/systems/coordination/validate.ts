/** Load validation of `doc.systems.coordination` (schema-first, plugins/sliceSchema). */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { DISCIPLINES, OBJECT_STATES, STATUS_ROLES } from './model';

const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_ID = 512;

const objectIdSchema = z
  .string()
  .min(1)
  .max(MAX_ID)
  .refine((key) => !RESERVED.has(key), 'reserved key');

const statusSchema = z.strictObject({
  state: z.enum(OBJECT_STATES),
  reason: z.string().refine((text) => text.trim() !== '', 'must be non-empty text'),
  byRole: z.enum(STATUS_ROLES),
  step: z.number().int().min(1),
  reopened: z.literal(true).optional(),
});

const ownershipSchema = z
  .strictObject({
    active: z.enum(DISCIPLINES).optional(),
    forceReason: z
      .string()
      .max(MAX_ID)
      .refine((text) => text.trim() !== '', 'must be non-empty text')
      .optional(),
    owners: z.record(objectIdSchema, z.enum(DISCIPLINES)),
  })
  .refine((record) => record.forceReason === undefined || record.active !== undefined, {
    message: 'forceReason needs an active discipline',
    path: ['forceReason'],
  });

const sliceSchema = z.strictObject({
  version: z.literal(1),
  status: z.record(objectIdSchema, statusSchema),
  ownership: ownershipSchema.optional(),
});

/** Errors of the raw slice `systems.coordination` (`undefined` = absent = valid), each prefixed with its path. */
export const coordinationErrors = (raw: unknown): string[] =>
  raw === undefined ? [] : sliceSchemaErrors(sliceSchema, raw, 'systems.coordination');
