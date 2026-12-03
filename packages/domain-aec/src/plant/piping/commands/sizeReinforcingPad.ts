import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { report } from '@core/commands/noop';
import { designPad } from '../padSizing';
import { refuse } from '../model';

const NAME = 'size_reinforcing_pad';
const positive = (what: string): z.ZodNumber => z.number().positive().max(1e6).describe(what);

/**
 * @affects none (query: returns the same document; results in `data`)
 * @invariant a closed form of ASME B31.3 304.3.3 (area replacement, branch at 90 degrees), every code factor is a parameter; the one default is the branch / pad allowable stress = the header's, listed in data.assumed; a preliminary design for a reviewer
 * @failure a header or branch thinner than the pressure design, no solution inside the reinforcement zone -> data.problem (never a pad); the branch larger than the header -> RTE_PAD_INVALID
 */
export const sizeReinforcingPad = defineCommand({
  name: NAME,
  annotations: { readOnly: true, idempotent: true },
  description:
    'Query: the reinforcing pad of a welded branch connection by area replacement (ASME B31.3 304.3.3, branch at 90 degrees; the equations are in data.method and must be checked against the edition in force; a preliminary design for a reviewer). ' +
    'Give the header and branch outside diameter and nominal wall (mm), design pressure and allowable stress (MPa), quality factor E, weld strength reduction W, coefficient Y (Table 304.1.1), the allowance c (corrosion + mechanical) and the mill undertolerance fraction (0.125 for seamless pipe). The branch and the pad take the allowable stress of the header unless branchAllowableStressMPa / padAllowableStressMPa are given (data.assumed says when the default was used); a lower branch or pad allowable reduces A3 / A4 by the stress ratio (304.3.3). A wall with t >= D / 6 is flagged in data.warnings (304.1.2(b)). ' +
    'Returns data = { padNeeded, padOutsideDiameterMm (smallest pad closing A1 at padThicknessMm, default the minimum header wall), padThicknessMm, a1Mm2 (required), a2Mm2 (header excess), a3Mm2 (branch excess), a4Mm2 (pad, after the stress ratio), branchStressRatio, padStressRatio, warnings, assumed, d1Mm, d2Mm, requiredHeaderMm, requiredBranchMm, problem, specPadAdequate (with specPadOutsideDiameterMm) }. ' +
    'Compare with the pad row of the spec (SIP cell of the branch table, resolve_branch). Does not modify the document.',
  params: z.object({
    headerOdMm: positive('Header outside diameter, mm.'),
    headerWallMm: positive('Header nominal wall, mm.'),
    branchOdMm: positive('Branch outside diameter, mm (not larger than the header).'),
    branchWallMm: positive('Branch nominal wall, mm.'),
    pressureMPa: z.number().min(0).max(1e4).describe('Design pressure P, MPa gauge.'),
    allowableStressMPa: positive('Allowable stress S at design temperature, MPa (give its source in your records).'),
    jointEfficiency: z.number().gt(0).max(1).describe('Quality factor E of the header seam (Table A-1B), 1 for seamless.'),
    weldStrengthReduction: z.number().gt(0).max(1).describe('Weld joint strength reduction factor W (302.3.5), 1 below the creep range.'),
    y: z.number().min(0).max(1).describe('Coefficient Y of Table 304.1.1 (0.4 for ferritic steel up to 482 degC).'),
    allowanceMm: z.number().min(0).max(1e3).describe('Corrosion plus mechanical allowance c, mm.'),
    millTolerance: z.number().min(0).max(0.5).describe('Mill undertolerance as a fraction of the nominal wall (0.125 for seamless pipe).'),
    branchAllowableStressMPa: positive(
      'Allowable stress Sb of the branch pipe, MPa. Default: the header allowable (data.assumed says so).',
    ).optional(),
    padAllowableStressMPa: positive(
      'Allowable stress Sp of the pad material, MPa. Default: the header allowable (data.assumed says so).',
    ).optional(),
    padThicknessMm: positive('Pad thickness T_r, mm. Default the minimum header wall.').optional(),
    specPadOutsideDiameterMm: positive('Outside diameter of the spec pad row to judge (resolve_branch, cell SIP).').optional(),
  }),
  run: (doc, params): CommandResult => {
    if (params.branchOdMm > params.headerOdMm)
      return refuse(
        doc,
        NAME,
        'RTE_PAD_INVALID',
        'a branch larger than its header is not a branch connection (area replacement assumes a header at least as large)',
        [],
        ['branchOdMm'],
      );
    const design = designPad(params);
    const adequate =
      params.specPadOutsideDiameterMm === undefined || design.padOutsideDiameterMm === null
        ? null
        : params.specPadOutsideDiameterMm >= design.padOutsideDiameterMm;
    return report(
      doc,
      `${NAME}: ${design.problem !== null ? `no pad design (${design.problem})` : design.padNeeded ? `pad of ${design.padOutsideDiameterMm === null ? '?' : +design.padOutsideDiameterMm.toFixed(1)} mm x ${+design.padThicknessMm.toFixed(2)} mm` : 'no pad needed'}; A1 ${+design.a1Mm2.toFixed(1)}, A2 ${+design.a2Mm2.toFixed(1)}, A3 ${+design.a3Mm2.toFixed(1)} mm2.`,
      {
        ...design,
        assumed: [
          ...(params.branchAllowableStressMPa === undefined ? ['branchAllowableStressMPa = the header allowable stress'] : []),
          ...(params.padAllowableStressMPa === undefined ? ['padAllowableStressMPa = the header allowable stress'] : []),
        ],
        specPadAdequate: adequate,
        specPadOutsideDiameterMm: params.specPadOutsideDiameterMm ?? null,
        method:
          'ASME B31.3 304.3.3 area replacement: t = P D / (2 (S E W + P Y)); d1 = Db - 2 (Tb - c); A1 = th d1; d2 = max(d1, (Tb - c) + (Th - c) + d1 / 2) <= Dh; A2 = (2 d2 - d1)(Th - th - c); L4 = min(2.5 (Th - c), 2.5 (Tb - c) + Tr); A3 = 2 L4 (Tb - tb - c) min(1, Sb / Sh); A4 = (Dp - Db) Tr min(1, Sp / Sh); Th, Tb = nominal x (1 - mill tolerance)',
        reviewRequired: true,
      },
    );
  },
});
