/** `check_anchor_bolts` (gap 12 S3P-EQP-06): anchor bolt design check of an equipment foundation and base plate / leg sizing where the equipment stands on legs. */

import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import type { EquipmentElement } from '@aec/building/types';
import { toMm } from '@core/model/units';
import { maxOf } from '@lib/arrayExtrema';
import { powInt } from '@lib/powInt';
import { emptyWeightKg } from '../../plant/equipment/commands/emptyWeight';
import { findEquipment } from '../ports/model';
import {
  ANCHOR_SOURCE,
  basePlateOf,
  basicBreakoutN,
  boltDemands,
  MOMENT_SENSES,
  edgePair,
  breakoutGroups,
  breakoutUtilisation,
  pryoutFactor,
  shearBreakoutN,
  sideFaceCheck,
  steelStrengthMpa,
  stressAreaMm2,
} from './anchorMath';
import { refuse } from './codes';
import { getFoundations } from './model';
import { sizeOrProblem } from './size';

/** Factor on the dead load of the base plate sizing (1.4 D, ASCE 7 / ACI 318 load combination 1), named default. */
const PLATE_LOAD_FACTOR = 1.4;

const round = (value: number, digits = 3): number => Math.round(value * powInt(10, digits)) / powInt(10, digits) + 0;

interface Finding {
  readonly code: string;
  readonly severity: 'fail';
  readonly message: string;
  readonly ids: readonly string[];
}

interface GivenLoads {
  readonly horizontalKn?: number | undefined;
  readonly momentXKnm?: number | undefined;
  readonly momentYKnm?: number | undefined;
  readonly upliftKn?: number | undefined;
  readonly emptyWeightKg?: number | undefined;
}
type ReliefSource = 'given' | 'equipment_weights' | 'none';

/** The given loads in N / N mm and the weight that may be credited against them: the empty weight given, else the one of equipment_weights, else 0. */
function designLoads(
  doc: CadDocument,
  element: EquipmentElement,
  given: GivenLoads,
): {
  readonly loads: { readonly upliftN: number; readonly horizontalN: number; readonly momentXNmm: number; readonly momentYNmm: number };
  readonly reliefKg: number;
  readonly reliefSource: ReliefSource;
} {
  const derived = given.emptyWeightKg === undefined ? emptyWeightKg(doc, element) : null;
  return {
    loads: {
      upliftN: (given.upliftKn ?? 0) * 1000,
      horizontalN: (given.horizontalKn ?? 0) * 1000,
      momentXNmm: (given.momentXKnm ?? 0) * 1e6,
      momentYNmm: (given.momentYKnm ?? 0) * 1e6,
    },
    reliefKg: given.emptyWeightKg ?? derived ?? 0,
    reliefSource: given.emptyWeightKg !== undefined ? 'given' : derived !== null ? 'equipment_weights' : 'none',
  };
}

const reliefNote = (reliefKg: number, source: ReliefSource, machineKg: number): string =>
  `factored loads: ${
    source === 'none'
      ? 'no empty weight is known, so no weight is credited against uplift and overturning (give loads.emptyWeightKg)'
      : `the empty weight ${round(reliefKg)} kg (${source}) relieves the tension at 0.9 D`
  }; the contents are never credited: the operating weight ${round(machineKg)} kg is a separate load state; every other load is taken as given (already factored)`;

/**
 * @affects none (query: results in `data`)
 * @invariant demand per bolt from the bolt pattern of the foundation (foundation port holes, else the footprint corners), the empty weight (never the contents) and the given loads; capacities after ACI 318M-14 ch. 17 cast-in headed bolts (cracked concrete, no supplementary reinforcement); every answer is unverified (grade B source) and review required
 * @failure unknown equipment / no foundation -> EQF_EQUIPMENT_UNKNOWN / EQF_NO_FOUNDATION; thread without a pitch and no coarse pitch for the diameter -> EQF_PARAM_INVALID; a check over capacity is a finding (status fail), not a refusal
 */
export const checkAnchorBolts = defineCommand({
  name: 'check_anchor_bolts',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Anchor bolt design check of the foundation of an equipment (add_equipment_foundation first), with FACTORED loads (the EMPTY weight relieves the tension at 0.9 D: loads.emptyWeightKg, else the empty weight of equipment_weights for a parametric vessel, exchanger, tank, or a pump / assembly with a vendor weight, else no relief at all, named in the answer; the operating weight is a load state of its own; uplift, moments and horizontal force are taken as given, already factored; moments are taken about the centroid of the bolts, each sense of the moments is evaluated as a load state of its own): the bolt pattern is the foundation port boltHoles or the footprint corners; demand per bolt ' +
    'from that weight (shared equally, relieves tension), loads.upliftKn (shared), loads.momentXKnm / momentYKnm (overturning about X / Y, elastic pattern, either sense) and loads.horizontalKn (shared; ' +
    'friction under the plate is not credited). Capacities (ACI 318M-14 chapter 17, cast-in headed bolts, cracked concrete, no supplementary reinforcement): steel tension phi 0.75 Ase futa and shear phi 0.65 x 0.6 Ase futa ' +
    '(Ase = ISO 898-1 stress area from the diameter and the thread pitch, coarse pitch of M10..M64 when threadPitchMm is omitted), concrete breakout in tension of the bolt group (kc 10, the area covered by the overlapping cones of 1.5 hef each way clipped ' +
    'to the concrete; bolts 3 hef or more apart are groups of their own, each checked against its own tension), pull-out phi 0.70 x 8 Abrg fc when headBearingAreaMm2 is given, concrete breakout in shear toward the nearest concrete edge (any direction) per bolt, side-face blowout (17.4.4, with headBearingAreaMm2), group pry-out (17.5.3), steel strength capped at min(1.9 fya, 860 MPa) (17.4.1.2; give bolt.yieldStrengthMpa for the 1.9 fya cap), steel shear x 0.80 on a grout pad (17.5.1.3), and the tension / shear interaction (limit 1.2 when both exceed 0.2). Edge distances and breakout areas use the real outline of the concrete (rectangle or octagon); embedmentMm must not exceed the concrete height (EQF_PARAM_INVALID). ' +
    'Where the equipment stands on legs (vessel / exchanger support legs) basePlates sizes one plate per leg: bearing side from phi 0.65 x 0.85 fc (rounded up to 10 mm, at least leg width + 50) and cantilever thickness ' +
    '(AISC Design Guide 1) from plate.yieldMpa; plate.legAllowableMpa adds the leg width that carries the leg load in compression. The clauses are listed as sources G3..G5 of the S3P pack (grade B, recalled, licensed text not held): the answer is `unverified` true and `reviewRequired` true ' +
    '(source and approximations are in the data); it is not an anchor design to ETA / EN 1992-4. Returns status (fail / pass_with_review), weights { operatingKg, reliefKg, reliefSource (given / equipment_weights / none) }, bolts[{ x, y, tensionKn, shearKn }], capacities, utilisation, findings[], basePlates[], source, approximations[].',
  params: z.object({
    equipment: z.string().min(1).describe('Equipment tag or element id with a foundation (add_equipment_foundation).'),
    bolt: z
      .object({
        diameterMm: z.number().positive().describe('Bolt diameter, mm.'),
        ultimateStrengthMpa: z
          .number()
          .positive()
          .describe('Ultimate tensile strength futa of the bolt steel, MPa (e.g. 400 for 4.6, 800 for 8.8). No default.'),
        yieldStrengthMpa: z
          .number()
          .positive()
          .optional()
          .describe(
            'Yield strength fya of the bolt steel, MPa: applies the cap futa <= 1.9 fya (17.4.1.2). Without it only the 860 MPa cap applies (named in the answer).',
          ),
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
        emptyWeightKg: z
          .number()
          .min(0)
          .optional()
          .describe(
            'Empty (dry) weight of the equipment, kg: the only weight credited against uplift and overturning (at 0.9 D). Default: the empty weight of equipment_weights when the equipment has one, else nothing is credited.',
          ),
      })
      .optional()
      .describe('Loads on the base besides the machine weight; omitted fields are 0 and named in the summary.'),
    plate: z
      .object({
        yieldMpa: z.number().positive().describe('Yield strength Fy of the base plate steel, MPa.'),
        loadFactor: z
          .number()
          .min(1)
          .optional()
          .describe(
            'Factor on the machine weight for the base plate and leg load (a factored load). Default 1.4 (1.4 D), named in the answer.',
          ),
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
    const { loads, reliefKg, reliefSource } = designLoads(doc, element, given);
    if (given.emptyWeightKg !== undefined && sized.machineKg > 0 && reliefKg > sized.machineKg)
      return fail('EQF_PARAM_INVALID', `loads.emptyWeightKg ${reliefKg} exceeds the operating weight ${sized.machineKg} kg`, [
        'loads.emptyWeightKg',
      ]);
    if (params.embedmentMm > sized.record.heightMm)
      return fail('EQF_PARAM_INVALID', `embedmentMm ${params.embedmentMm} exceeds the concrete height ${sized.record.heightMm} mm`, [
        'embedmentMm',
      ]);
    const n = sized.anchorBolts.length;
    const [hef, fc, d] = [params.embedmentMm, params.concreteStrengthMpa, params.bolt.diameterMm];
    const futa = steelStrengthMpa(params.bolt.ultimateStrengthMpa, params.bolt.yieldStrengthMpa);
    const grouted = sized.record.groutMm > 0;
    const steelTension = 0.75 * area * futa;
    const steelShear = 0.65 * 0.6 * area * futa * (grouted ? 0.8 : 1);
    const outline = sized.outline as ReadonlyArray<readonly [number, number]>;
    const head = params.bolt.headBearingAreaMm2;
    const pullout = head === undefined ? Infinity : 0.7 * 8 * head * fc;
    const pair = sized.anchorBolts.map((bolt) => edgePair(bolt, outline));
    const governing = pair.reduce((worst, candidate) => (candidate.ca1 < worst.ca1 ? candidate : worst));
    const edge = Math.max(governing.ca1, 1);
    const breakoutShear = 0.7 * shearBreakoutN(d, hef, edge, governing.ca2, fc, sized.record.heightMm);
    const pryoutPhi = 0.7 * pryoutFactor(hef);
    const pryoutGroups = breakoutGroups(sized.anchorBolts, hef, outline, fc);
    const pryout = pryoutPhi * pryoutGroups.reduce((sum, group) => sum + group.strengthN, 0);
    // each sense of the moments, with the equipment empty and operating (an eccentric weight can add tension), is a load state of its own; the worst utilisation of every mode governs
    const masses = [...new Set([reliefKg, sized.machineKg])];
    const cases = masses.flatMap((massKg) => MOMENT_SENSES.map((sense) => ({ weightN: 0.9 * massKg * 9.80665, sense })));
    const states = cases.map(({ weightN, sense }) => {
      const demands = boltDemands(sized.anchorBolts, { ...loads, weightN }, sense);
      const maxTension = maxOf(demands.map((demand) => demand.tensionN));
      const tensioned = demands.filter((demand) => demand.tensionN > 0);
      const groups = breakoutGroups(
        tensioned.map((demand): [number, number] => [demand.x, demand.y]),
        hef,
        outline,
        fc,
      );
      const breakoutTension = groups.length === 0 ? Infinity : 0.7 * groups.reduce((sum, group) => sum + group.strengthN, 0);
      const side = head === undefined ? { utilisation: 0, capacityPerBoltN: null } : sideFaceCheck(tensioned, outline, hef, head, fc);
      return {
        demands,
        maxTension,
        breakoutTension,
        side,
        util: {
          steelTension: maxTension / steelTension,
          breakoutTension: breakoutUtilisation(groups, 0.7, (bolt) => tensioned[bolt]?.tensionN ?? 0),
          pullout: maxTension / pullout,
          sideFaceBlowout: side.utilisation,
        },
      };
    });
    const state = states.reduce((worst, candidate) => (candidate.maxTension > worst.maxTension ? candidate : worst));
    const { demands, maxTension, breakoutTension } = state;
    const sideFaceCapacity = state.side.capacityPerBoltN;
    const shear = maxOf(demands.map((demand) => demand.shearN));
    const util = {
      steelTension: maxOf(states.map((candidate) => candidate.util.steelTension)),
      steelShear: shear / steelShear,
      breakoutTension: maxOf(states.map((candidate) => candidate.util.breakoutTension)),
      pullout: maxOf(states.map((candidate) => candidate.util.pullout)),
      sideFaceBlowout: maxOf(states.map((candidate) => candidate.util.sideFaceBlowout)),
      breakoutShear: shear / breakoutShear,
      pryout: breakoutUtilisation(pryoutGroups, pryoutPhi, () => shear),
    };
    const tensionRatio = Math.max(util.steelTension, util.breakoutTension, util.pullout, util.sideFaceBlowout);
    const shearRatio = Math.max(util.steelShear, util.breakoutShear, util.pryout);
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
    over('EQF_ANCHOR_SIDEFACE', util.sideFaceBlowout, 'side-face blowout');
    over('EQF_ANCHOR_BREAKOUT_SHEAR', util.breakoutShear, 'concrete breakout in shear');
    over('EQF_ANCHOR_PRYOUT', util.pryout, 'pry-out');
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
    const plateFactor = plateSteel?.loadFactor ?? PLATE_LOAD_FACTOR;
    const basePlates =
      legs === null || plateSteel === undefined
        ? []
        : Array.from({ length: legs.count }, (_unused, k) => {
            const loadN = (plateFactor * sized.machineKg * 9.80665) / legs.count;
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
      reliefNote(reliefKg, reliefSource, sized.machineKg),
      'breakout groups: bolts closer than 3 hef in both plan directions act together, the area is what their cones cover (17.2.1.1, 17.4.2.1); breakoutTensionGroupKn and pryoutKn are the sums over the groups, the utilisations are those of the worst group',
      "cracked concrete, no supplementary reinforcement; psi_ed,N (17.4.2.5) and psi_ed,V (17.5.2.6) applied; not applied: the hef' reduction of 17.4.2.3, the eccentricity factor psi_ec,N (17.4.2.4), anchor groups in shear, the 17.5.2.7 / 17.5.2.8 factors",
      'the net vertical force (uplift - 0.9 weight) acts at the equipment origin: shared equally plus its eccentricity moment about the bolt centroid; each of the four senses of the moments is a load state, the worst utilisation of every mode is reported',
      'side-face blowout carries the corner factor (1 + ca2 / ca1) / 4 and the group form (1 + s / 6 ca1) for bolts along one edge (17.4.4.1, 17.4.4.2)',
      'the 1.9 fya cap of futa is applied only when bolt.yieldStrengthMpa is given; the 860 MPa cap always',
      'shear: the governing edge is the nearest edge of the concrete outline in any direction, AVc / AVco from the member thickness and the perpendicular edge ca2 (single-anchor form)',
      ...(params.bolt.headBearingAreaMm2 === undefined
        ? ['pull-out and side-face blowout (17.4.4) are not checked without bolt.headBearingAreaMm2']
        : []),
      'friction under the base plate and grout are not credited (a grout pad reduces the steel shear to 0.80); the moments act in either sense on each axis about the bolt centroid',
      `the base plate sizing treats each leg as carrying ${plateFactor} x weight / legs (factored dead load) with the leg width as the loaded area`,
    ];
    const status = findings.length > 0 ? 'fail' : 'pass_with_review';
    return report(
      doc,
      `check_anchor_bolts: ${element.mark} ${n} bolt(s) M${d}, max tension ${round(maxTension / 1000)} kN, shear ${round(shear / 1000)} kN per bolt, ${reliefSource === 'none' ? 'no empty weight known, none credited against uplift' : `0.9 x empty weight ${round(reliefKg)} kg credited`}, max utilisation ${round(Math.max(tensionRatio, shearRatio))}, interaction ${round(interaction)} / ${limit}: ${status}` +
        `${findings.length > 0 ? ` (${findings.map((finding) => finding.code).join(', ')})` : ''}; unverified (ACI 318M-14 ch. 17, grade B), review required${Object.keys(given).length === 0 ? '; no loads given beyond the weight' : ''}.`,
      {
        status,
        equipment: element.mark,
        weights: { operatingKg: round(sized.machineKg), reliefKg: round(reliefKg), reliefSource },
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
          pryoutKn: round(pryout / 1000),
          sideFaceBlowoutKn: sideFaceCapacity === null ? null : round(sideFaceCapacity / 1000),
          steelStrengthMpa: futa,
          edgeDistanceMm: round(edge),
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
