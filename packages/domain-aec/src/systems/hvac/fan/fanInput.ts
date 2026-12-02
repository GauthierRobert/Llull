/** Fan description as commands take it ({ flowM3s, pressurePa } objects) and as the slice stores it ((Q, dp) tuples). */

import { z } from '@core/commands/schema';
import type { FanData } from '../model';

export const fanInput = z
  .object({
    curve: z
      .array(
        z.object({ flowM3s: z.number().describe('Flow, m3/s.'), pressurePa: z.number().describe('Total pressure rise at that flow, Pa.') }),
      )
      .describe('Fan curve points (>= 3, flow strictly increasing, pressure not increasing), at speed ratio 1.'),
    powerCurve: z
      .array(z.object({ flowM3s: z.number().describe('Flow, m3/s.'), powerW: z.number().describe('Shaft power at that flow, W.') }))
      .describe('Shaft power points (flow strictly increasing) at speed ratio 1; not with efficiency.')
      .optional(),
    efficiency: z.number().describe('Total efficiency in (0, 1] (shaft power = Q dp / efficiency); not with powerCurve.').optional(),
    source: z.string().describe('Source of the data (maker data sheet).').optional(),
  })
  .describe('Fan data.');

type FanInput = z.infer<typeof fanInput>;

export const toFanData = (input: FanInput): FanData => ({
  curve: input.curve.map((point) => [point.flowM3s, point.pressurePa] as const),
  ...(input.powerCurve === undefined ? {} : { powerCurve: input.powerCurve.map((point) => [point.flowM3s, point.powerW] as const) }),
  ...(input.efficiency === undefined ? {} : { efficiency: input.efficiency }),
  ...(input.source === undefined ? {} : { source: input.source }),
});
