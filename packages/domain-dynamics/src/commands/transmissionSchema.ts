/** add_transmission parameters. */

import { z } from '@core/commands/schema';
import { sourceSchema } from './motorSchemas';

export const transmissionParams = z.object({
  kind: z.enum(['gear', 'belt', 'lead_screw', 'ball_screw', 'rack_pinion']).describe('Transmission kind.'),
  driver: z.string().optional().describe('gear, belt: revolute joint id that drives (the input).'),
  driven: z.string().optional().describe('gear, belt: revolute joint id that follows.'),
  ratio: z
    .number()
    .optional()
    .describe('gear: speed(driven) / speed(driver), negative reverses. Give this OR `teeth`; with both they must agree.'),
  teeth: z
    .tuple([z.number().int().positive(), z.number().int().positive()])
    .optional()
    .describe('gear: tooth counts [driver, driven]: ratio = driverTeeth / drivenTeeth (negated by `reverseRotation`).'),
  reverseRotation: z
    .boolean()
    .optional()
    .describe('gear with `teeth`: true for an external spur mesh (driven turns the other way). Default false.'),
  driverDiameterMm: z.number().optional().describe('belt: driver pulley pitch diameter, mm (> 0).'),
  drivenDiameterMm: z.number().optional().describe('belt: driven pulley pitch diameter, mm (> 0).'),
  screw: z.string().optional().describe('lead_screw, ball_screw: revolute joint id of the screw (the input).'),
  nut: z.string().optional().describe('lead_screw, ball_screw: prismatic joint id of the nut.'),
  pinion: z.string().optional().describe('rack_pinion: revolute joint id of the pinion (the input).'),
  rack: z.string().optional().describe('rack_pinion: prismatic joint id of the rack.'),
  leadMm: z
    .number()
    .optional()
    .describe('screws: advance of the nut per screw revolution, mm (> 0); the positive screw sense advances the nut along its joint axis.'),
  meanDiameterMm: z.number().optional().describe('lead_screw: mean thread diameter d_m, mm (> 0).'),
  mu: z
    .number()
    .optional()
    .describe(
      'lead_screw: coefficient of friction of the thread flanks (>= 0): steel on bronze 0.08-0.15 lubricated, 0.35 dry steel on steel.',
    ),
  flankAngleDeg: z.number().optional().describe('lead_screw: flank half-angle α_n in degrees, [0, 90). Default 0 (square thread).'),
  pitchRadiusMm: z.number().optional().describe('rack_pinion: pitch radius of the pinion, mm (> 0).'),
  efficiency: z
    .number()
    .optional()
    .describe(
      'gear, belt, ball_screw, rack_pinion: forward efficiency in (0, 1]. gear / belt / rack default 1 (ideal); required for ball_screw.',
    ),
  efficiencyBack: z
    .number()
    .optional()
    .describe('gear, rack_pinion, ball_screw: back-drive efficiency in (0, 1]. Default = efficiency (required for ball_screw).'),
  backlashDeg: z.number().optional().describe('gear: total angular gap at the driven shaft, degrees (> 0).'),
  backlashMm: z.number().optional().describe('rack_pinion: total linear gap of the rack, mm (> 0).'),
  meshStiffnessNmPerRad: z.number().optional().describe('gear with backlash: contact stiffness at the driven shaft, N·m/rad (> 0).'),
  meshStiffnessNPerM: z.number().optional().describe('rack_pinion with backlash: contact stiffness at the rack, N/m (> 0).'),
  meshDampingRatio: z.number().optional().describe('gear / rack_pinion with backlash: damping ratio of the contact (> 0, default 0.5).'),
  backlashInertia: z
    .enum(['fixed', 'per_step'])
    .optional()
    .describe(
      'gear / rack_pinion with backlash: inertia the mesh edges are damped for. "fixed" (default): the reflected inertia 1 / (ratio² / I_driver + 1 / I_driven) at the start pose for the whole run. "per_step": re-measured at every physics step in which an edge is within reach (constrained inertia along ratio · q_driver − q_driven, stops and dry friction left out), so the mesh keeps its stiffness and damping ratio when the reflected inertia changes with the configuration; its start value is the LOCKED reflected inertia (rigid carried bodies), so on a chain with free distal joints it differs from "fixed" even at the start pose; floored at 100 · stiffness · timestep² (ω_n·Δt <= 0.1). Cost: one extra forward pass plus one per edge in each step where an edge is within reach (MuJoCo); the reference engine takes single steps then. An edge is in reach within 1 mm / 1 mrad of engaging plus the travel of the step, so a gap below ~2 mm (typical rack_pinion) is measured at every step and the reference engine single-steps the whole run. simulate_motion data.stopInertia[<transmission id>] reports steps measured, steps floored, smallest / largest inertia and largest ω_n·Δt.',
    ),
  source: sourceSchema.optional().describe('Where the efficiencies / geometry come from (recommended: grades the result).'),
  id: z.string().optional().describe('Optional explicit transmission id.'),
});
