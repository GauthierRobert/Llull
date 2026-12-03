/** Bounds of a pipe-bending machine record (S3P-PIP-12): the one schema `set_bending_machines` validates with and the document loader re-checks. */

import { z } from '@core/commands/schema';
import type { BendingMachine } from '@aec/plant/types';

export const MAX_BENDING_MACHINES = 200;

const positive = z.number().positive().finite();

export const bendingMachineSchema = z.object({
  id: z.string().min(1).max(64).describe('Machine id, unique in the project (e.g. "CNC-60").'),
  name: z.string().min(1).max(120).optional().describe('Display name.'),
  maxDn: z.number().int().positive().max(5000).optional().describe('Largest nominal size DN the machine bends. Omit = no size limit.'),
  minOdMm: positive.optional().describe('Smallest pipe outside diameter, mm.'),
  maxOdMm: positive.optional().describe('Largest pipe outside diameter, mm.'),
  minWallMm: positive.optional().describe('Thinnest pipe wall, mm.'),
  maxWallMm: positive.optional().describe('Thickest pipe wall, mm.'),
  minRadiusD: positive.describe('Smallest bend centreline radius in pipe outside diameters (the tightest die: 3 = 3D).'),
  maxRadiusD: positive.optional().describe('Largest bend centreline radius in outside diameters. Omit = no upper limit.'),
  minStraightBetweenBendsMm: z
    .number()
    .min(0)
    .finite()
    .optional()
    .describe('Shortest straight pipe between two bends (clamp length), mm. Omit = none.'),
  gripLengthMm: z
    .number()
    .min(0)
    .finite()
    .optional()
    .describe('Shortest straight pipe from a pipe end to the first bend (collet grip length), mm. Omit = none.'),
  maxAngleDeg: z.number().positive().max(180).optional().describe('Largest bend angle, degrees. Omit = 180.'),
});

const ORDERED: ReadonlyArray<readonly [keyof BendingMachine, keyof BendingMachine]> = [
  ['minOdMm', 'maxOdMm'],
  ['minWallMm', 'maxWallMm'],
  ['minRadiusD', 'maxRadiusD'],
];

/** What is wrong with a machine record that passed the schema (a minimum above its maximum), or null. */
export function machineProblem(machine: BendingMachine): string | null {
  for (const [low, high] of ORDERED) {
    const [a, b] = [machine[low], machine[high]];
    if (typeof a === 'number' && typeof b === 'number' && a > b) return `machine ${machine.id}: ${low} ${a} is above ${high} ${b}`;
  }
  return null;
}
