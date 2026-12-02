/** `check_anchor_bolts` (gap 12 S3P-EQP-06): anchor bolt design check of an equipment foundation and base plate / leg sizing where the equipment stands on legs. */

import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { toMm } from '@core/model/units';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { powInt } from '@lib/powInt';
import { findEquipment } from '../ports/model';
import { ANCHOR_SOURCE, basePlateOf, basicBreakoutN, boltDemands, groupBreakoutN, shearBreakoutN, stressAreaMm2 } from './anchorMath';
import { refuse } from './codes';
import { getFoundations } from './model';
import { sizeOrProblem } from './size';

const round = (value: number, digits = 3): number => Math.round(value * powInt(10, digits)) / powInt(10, digits) + 0;

interface Finding {
  readonly code: string;
  readonly severity: 'fail';
  readonly message: string;
  readonly ids: readonly string[];
}

/**
 * @affects none (query: results in `data`)
 * @invariant demand per bolt from the bolt pattern of the foundation (foundation port holes, else the footprint corners), the machine weight and the given loads; capacities after ACI 318M-14 ch. 17 cast-in headed bolts (cracked concrete, no supplementary reinforcement); every answer is unverified (grade B source) and review required
 * @failure unknown equipment / no foundation -> EQF_EQUIPMENT_UNKNOWN / EQF_NO_FOUNDATION; thread without a pitch and no coarse pitch for the diameter -> EQF_PARAM_INVALID; a check over capacity is a finding (status fail), not a refusal
 */
export const checkAnchorBolts = defineCommand({
  name: 'check_anchor_bolts',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Anchor bolt design check of the foundation of an equipment (add_equipment_foundation first): the bolt pattern is the foundation port boltHoles or the footprint corners; demand per bolt ' +
    'from the machine weight (shared equally, relieves tension), loads.upliftKn (shared), loads.momentXKnm / momentYKnm (overturning about X / Y, elastic pattern, either sense) and loads.horizontalKn (shared; ' +
    'friction under the plate is not credited). Capacities (ACI 318M-14 chapter 17, cast-in headed bolts, cracked concrete, no supplementary reinforcement): steel tension phi 0.75 Ase futa and shear phi 0.65 x 0.6 Ase futa ' +
    '(Ase = ISO 898-1 stress area from the diameter and the thread pitch, coarse pitch of M10..M64 when threadPitchMm is omitted), concrete breakout in tension of the bolt group (kc 10, projected area of 3 hef beyond the outer bolts clipped ' +
    'to the concrete), pull-out phi 0.70 x 8 Abrg fc when headBearingAreaMm2 is given, concrete breakout in shear toward the nearest concrete edge (any direction) per bolt, and the tension / shear interaction (limit 1.2 when both exceed 0.2). ' +
    'Where the equipment stands on legs (vessel / exchanger support legs) basePlates sizes one plate per leg: bearing side from phi 0.65 x 0.85 fc (rounded up to 10 mm, at least leg width + 50) and cantilever thickness ' +
    '(AISC Design Guide 1) from plate.yieldMpa; plate.legAllowableMpa adds the leg width that carries the leg load in compression. The clauses are listed as sources G3..G5 of the S3P pack (grade B, recalled, licensed text not held): the answer is `unverified` true and `reviewRequired` true ' +
    '(source and approximations are in the data); it is not an anchor design to ETA / EN 1992-4. Returns status (fail / pass_with_review), bolts[{ x, y, tensionKn, shearKn }], capacities, utilisation, findings[], basePlates[], source, approximations[].',
  params: z.object({
    equipment: z.string().min(1).describe('Equipment tag or element id with a foundation (add_equipment_foundation).'),
    bolt: z
      .object({
        diameterMm: z.number().positive().describe('Bolt diameter, mm.'),
        ultimateStrengthMpa: z
          .number()
          .positive()
          .describe('Ultimate tensile strength futa of the bolt steel, MPa (e.g. 400 for 4.6, 800 for 8.8). No default.'),
        threadPitchMm: z
          .number()
          .positive()
          .optional()
          .describe('Thread pitch, mm. Default: ISO 261 coarse pitch of the standard diameters (M10..M64).'),
        headBearingAreaMm2: z
          .number()
          .positive()
          .optional()
          .describe('Net bearing area of the bolt head / nut, mm2: adds the pull-out check 8 Abrg fc.'),
      })
      .describe('The anchor bolt (every bolt of the pattern is the same).'),
    embedmentMm: z.number().positive().describe('Effective embedment hef of the bolts in the concrete, mm.'),
    concreteStrengthMpa: z.number().positive().describe('Characteristic cylinder strength fc of the foundation concrete, MPa.'),
    loads: z
      .object({
        horizontalKn: z.number().min(0).optional().describe('Horizontal force at the base, kN (shared equally by the bolts). Default 0.'),
        momentXKnm: z.number().optional().describe('Overturning moment about the equipment X axis, kN m (either sense). Default 0.'),
        momentYKnm: z.number().optional().describe('Overturning moment about the equipment Y axis, kN m (either sense). Default 0.'),
        upliftKn: z.number().min(0).optional().describe('Extra vertical uplift (wind, seismic), kN. Default 0.'),
      })
      .optional()
      .describe('Loads on the base besides the machine weight; omitted fields are 0 and named in the summary.'),
    plate: z
      .object({
        yieldMpa: z.number().positive().describe('Yield strength Fy of the base plate steel, MPa.'),
        legAllowableMpa: z
          .number()
          .positive()
          .optional()
          .describe('Allowable compressive stress of the leg material, MPa: adds the leg width needed.'),
      })
      .optional()
      .describe('Base plate steel for the legs sizing (needs the equipment to stand on legs).'),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, reason: string, paths: string[]): CommandResult =>
      refuse(doc, 'check_anchor_bolts', code, reason, [], paths);
    const element = findEquipment(doc, params.equipment);
    if (element === undefined) return fail('EQF_EQUIPMENT_UNKNOWN', `no equipment ${params.equipment}`, ['equipment']);
    const slice = getFoundations(doc);
    const record = Object.hasOwn(slice.foundations, element.id) ? slice.foundations[element.id] : undefined;
    const sized = record === undefined ? null : sizeOrProblem(doc, record);
    if (sized === null || 'problem' in sized)
      return fail('EQF_NO_FOUNDATION', `${element.mark} has no valid foundation (add_equipment_foundation)`, ['equipment']);
    const area = stressAreaMm2(params.bolt.diameterMm, params.bolt.threadPitchMm);
    if (area === null)
      return fail('EQF_PARAM_INVALID', `no coarse pitch is known for M${params.bolt.diameterMm}: give bolt.threadPitchMm`, [
        'bolt.threadPitchMm',
      ]);
    const given = params.loads ?? {};
    const loads = {
      weightN: sized.machineKg * 9.80665,
      upliftN: (given.upliftKn ?? 0) * 1000,
      horizontalN: (given.horizontalKn ?? 0) * 1000,
      momentXNmm: (given.momentXKnm ?? 0) * 1e6,
      momentYNmm: (given.momentYKnm ?? 0) * 1e6,
    };
    const demands = boltDemands(sized.anchorBolts, loads);
    const n = demands.length;
    const [futa, hef, fc, d] = [params.bolt.ultimateStrengthMpa, params.embedmentMm, params.concreteStrengthMpa, params.bolt.diameterMm];
    const steelTension = 0.75 * area * futa;
    const steelShear = 0.65 * 0.6 * area * futa;
    const maxTension = maxOf(demands.map((demand) => demand.tensionN));
    const groupTension = demands.reduce((sum, demand) => sum + demand.tensionN, 0);
    const tensioned = demands.filter((demand) => demand.tensionN > 0).map((demand): [number, number] => [demand.x, demand.y]);
    const breakoutTension =
      tensioned.length === 0 ? Infinity : 0.7 * groupBreakoutN(tensioned, hef, [sized.blockMm[0], sized.blockMm[1]], fc);
    const pullout = params.bolt.headBearingAreaMm2 === undefined ? Infinity : 0.7 * 8 * params.bolt.headBearingAreaMm2 * fc;
    const edge = minOf(
      sized.anchorBolts.map((bolt) => Math.min(sized.blockMm[0] / 2 - Math.abs(bolt[0]), sized.blockMm[1] / 2 - Math.abs(bolt[1]))),
    );
    const breakoutShear = 0.7 * shearBreakoutN(d, hef, Math.max(edge, 1), fc);
    const shear = maxOf(demands.map((demand) => demand.shearN));
    const util = {
      steelTension: maxTension / steelTension,
      steelShear: shear / steelShear,
      breakoutTension: groupTension / breakoutTension,
      pullout: maxTension / pullout,
      breakoutShear: shear / breakoutShear,
    };
    const tensionRatio = Math.max(util.steelTension, util.breakoutTension, util.pullout);
    const shearRatio = Math.max(util.steelShear, util.breakoutShear);
    const interaction = tensionRatio > 0.2 && shearRatio > 0.2 ? tensionRatio + shearRatio : Math.max(tensionRatio, shearRatio);
    const limit = tensionRatio > 0.2 && shearRatio > 0.2 ? 1.2 : 1;
    const ids = [element.id];
    const findings: Finding[] = [];
    const over = (code: string, ratio: number, what: string): void => {
      if (ratio > 1) findings.push({ code, severity: 'fail', ids, message: `${element.mark}: ${what} utilisation ${round(ratio)} > 1` });
    };
    over('EQF_ANCHOR_TENSION', util.steelTension, 'anchor steel tension');
    over('EQF_ANCHOR_SHEAR', util.steelShear, 'anchor steel shear');
    over('EQF_ANCHOR_BREAKOUT_TENSION', util.breakoutTension, 'concrete breakout in tension (bolt group)');
    over('EQF_ANCHOR_PULLOUT', util.pullout, 'pull-out');
    over('EQF_ANCHOR_BREAKOUT_SHEAR', util.breakoutShear, 'concrete breakout in shear');
    if (interaction > limit)
      findings.push({
        code: 'EQF_ANCHOR_INTERACTION',
        severity: 'fail',
        ids,
        message: `${element.mark}: tension / shear interaction ${round(interaction)} > ${limit}`,
      });
    const template = element.plant?.template;
    const legs =
      (template?.kind === 'vessel' || template?.kind === 'exchanger') && template.support.type === 'legs' ? template.support : null;
    const plateSteel = params.plate;
    const basePlates =
      legs === null || plateSteel === undefined
        ? []
        : Array.from({ length: legs.count }, (_unused, k) => {
            const loadN = loads.weightN / legs.count;
            const plate = basePlateOf(loadN, toMm(doc, legs.legWidth), fc, plateSteel.yieldMpa);
            const allowable = plateSteel.legAllowableMpa;
            return {
              leg: k + 1,
              loadKn: round(loadN / 1000),
              sideMm: plate.sideMm,
              thicknessMm: plate.thicknessMm,
              bearingMpa: round(plate.bearingMpa),
              legWidthMm: toMm(doc, legs.legWidth),
              ...(allowable === undefined ? {} : { requiredLegWidthMm: Math.ceil(Math.sqrt(loadN / allowable)) }),
            };
          });
    const notes = [
      'cracked concrete, no supplementary reinforcement, no edge / eccentricity / thickness modification factors beyond the projected-area ratio',
      'shear breakout toward the nearest concrete edge in any direction, per bolt, single-anchor ratio AVc / AVco = 1',
      'friction under the base plate and grout are not credited; the moments act in either sense on each axis',
      'the base plate sizing treats each leg as carrying weight / legs with the leg width as the loaded area',
    ];
    const status = findings.length > 0 ? 'fail' : 'pass_with_review';
    return report(
      doc,
      `check_anchor_bolts: ${element.mark} ${n} bolt(s) M${d}, max tension ${round(maxTension / 1000)} kN, shear ${round(shear / 1000)} kN per bolt, max utilisation ${round(Math.max(tensionRatio, shearRatio))}, interaction ${round(interaction)} / ${limit}: ${status}` +
        `${findings.length > 0 ? ` (${findings.map((finding) => finding.code).join(', ')})` : ''}; unverified (ACI 318M-14 ch. 17, grade B), review required${Object.keys(given).length === 0 ? '; no loads given beyond the machine weight' : ''}.`,
      {
        status,
        equipment: element.mark,
        bolts: demands.map((demand) => ({
          x: demand.x,
          y: demand.y,
          tensionKn: round(demand.tensionN / 1000),
          shearKn: round(demand.shearN / 1000),
        })),
        capacities: {
          steelTensionKn: round(steelTension / 1000),
          steelShearKn: round(steelShear / 1000),
          breakoutTensionGroupKn: Number.isFinite(breakoutTension) ? round(breakoutTension / 1000) : null,
          pulloutKn: Number.isFinite(pullout) ? round(pullout / 1000) : null,
          breakoutShearKn: round(breakoutShear / 1000),
          basicBreakoutKn: round(basicBreakoutN(fc, hef) / 1000),
          stressAreaMm2: round(area),
        },
        utilisation: {
          ...Object.fromEntries(Object.entries(util).map(([key, value]) => [key, round(value)])),
          interaction: round(interaction),
          interactionLimit: limit,
        },
        findings,
        basePlates,
        source: ANCHOR_SOURCE,
        approximations: notes,
        unverified: true,
        reviewRequired: true,
      },
    );
  },
});
