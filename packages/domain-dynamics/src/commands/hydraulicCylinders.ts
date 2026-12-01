/** add_hydraulic_cylinder / set_hydraulic_valve: a double-acting cylinder behind a meter-in valve as dynamics data, run by simulate_motion with its chamber pressure as state. */

import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import type { DynamicsModel } from '@core/model/dynamics';
import type { HydraulicCylinder, HydraulicValve } from '@core/model/hydraulics';
import { defineCommand, z } from '@core/commands/schema';
import { changed, codedRejection, failer } from '@core/commands/noop';
import { idOrNext } from '@lib/explicitId';
import { idTakenInDynamicsOrFlight } from '../flight/model';
import { dynamicsOf, withDynamics } from './bodies';
import { sourceSchema, toSource } from './motorSchemas';

const NAME = 'add_hydraulic_cylinder';
const REMEDY: Readonly<Record<string, string>> = {
  HYD_JOINT_INVALID: 'Give a prismatic joint of the model (add_body_joint kind "prismatic"): the piston rod moves along it.',
  HYD_PROFILE_INVALID:
    'Create the valve command with add_motion_profile quantity "opening" (unit fraction or %), or give a constant `opening` in (0, 1].',
  HYD_MODE_INVALID:
    'The regenerative circuit only extends: set direction "extend", or use circuit "meter_in" / "meter_out". inletCompressibility / inletOrificeAreaMm2 need circuit "meter_out" (the orifice also inletCompressibility true); on meter_out a check valve or pump limit needs inletCompressibility true.',
  HYD_RETURN_VOLUME_MISSING:
    'Give returnDeadVolumeCm3 (volume of the opposite chamber, hose included, at the stroke end where it is smallest) for circuit "meter_out" or "regenerative".',
  HYD_GEOMETRY_INVALID: 'Give 0 < rodDiameterMm < boreMm and 0 <= initialExtensionMm <= strokeMm.',
};

/** The valve of a call (a stored opening profile or a constant opening), or why it is not one. */
function valveOf(
  dynamics: DynamicsModel,
  input: { readonly valveProfile?: string | undefined; readonly opening?: number | undefined },
): HydraulicValve | string {
  if ((input.valveProfile === undefined) === (input.opening === undefined)) return 'give exactly one of `valveProfile` or `opening`';
  if (input.opening !== undefined) return { opening: input.opening };
  const profile = dynamics.profiles?.[input.valveProfile ?? ''];
  if (profile === undefined) return `valve profile '${input.valveProfile}' not found (add_motion_profile first)`;
  if (profile.quantity !== 'opening')
    return `valve profile '${profile.id}' is a ${profile.quantity} profile; the valve needs quantity "opening"`;
  return { profile: profile.id };
}

const describeValve = (valve: HydraulicValve): string =>
  'profile' in valve ? `valve profile '${valve.profile}'` : `valve opening ${valve.opening}`;

/** Why the inlet-compressibility fields (and the check valve / pump limit that depend on them on meter_out) do not fit the circuit of a call, or null. */
function inletModeProblem(params: {
  readonly circuit?: string | undefined;
  readonly inletCompressibility?: boolean | undefined;
  readonly inletOrificeAreaMm2?: number | undefined;
  readonly supplyCheckValve?: unknown;
  readonly pumpFlowLimitLpm?: number | undefined;
}): string | null {
  const inlet = params.inletCompressibility === true;
  if (params.circuit !== 'meter_out' && (inlet || params.inletOrificeAreaMm2 !== undefined))
    return `inletCompressibility and inletOrificeAreaMm2 describe the feeding chamber of a meter_out cylinder, circuit is '${params.circuit ?? 'meter_in'}'`;
  if (params.inletOrificeAreaMm2 !== undefined && !inlet)
    return 'inletOrificeAreaMm2 is the orifice of the compressible feeding chamber: set inletCompressibility true';
  if (params.circuit === 'meter_out' && !inlet && (params.supplyCheckValve !== undefined || params.pumpFlowLimitLpm !== undefined))
    return 'on meter_out the feeding chamber is held at the supply, so supplyCheckValve and pumpFlowLimitLpm have nothing to act on: set inletCompressibility true';
  return null;
}

/**
 * @affects adds 1 hydraulic cylinder to doc.dynamics.hydraulicCylinders (affected: [cylinderId])
 * @invariant joint exists and is prismatic; 0 < rodDiameterMm < boreMm; 0 <= initialExtensionMm <= strokeMm; every area, pressure, density, bulk modulus and volume > 0; Cd in (0, 1];
 *   exactly one of valveProfile (an `opening` profile) and opening; per circuit: meter_in = the chamber the supply feeds is the cap (extend) or the annulus (retract), the other chamber is at tank pressure; meter_out = returnDeadVolumeCm3 > 0, the supply feeds that chamber directly and the valve is on the other chamber's return to tank; regenerative = direction extend and returnDeadVolumeCm3 > 0, the annulus is joined to the cap side
 * @failure unknown / non-prismatic joint (HYD_JOINT_INVALID), circuit regenerative with direction retract, meter_out / regenerative without returnDeadVolumeCm3, a piston seal on regenerative, inletCompressibility / inletOrificeAreaMm2 off meter_out or the orifice without inletCompressibility, or a check valve / pump limit on meter_out without inletCompressibility (HYD_MODE_INVALID), rod not smaller than the bore or extension outside the stroke (HYD_GEOMETRY_INVALID), both or neither valve, unknown profile or one that is not an
 *   opening profile (HYD_PROFILE_INVALID), taken id -> no-op
 */
export const addHydraulicCylinder = defineCommand({
  name: NAME,
  description:
    'Add a double-acting hydraulic cylinder, driven one way per record (circuit `meter_in` default: through one valve with the other chamber returning to tank; or `meter_out`; or `regenerative`, see `circuit`), on a PRISMATIC joint, run by simulate_motion with the chamber pressure as its state (the document-data counterpart of the read-only size_hydraulic_cylinder). ' +
    'METER_IN (default): the supply (constant gauge pressure `supplyPressurePa`) feeds ONE chamber through the valve orifice: the cap chamber when `direction` is "extend" (area = bore), the annulus when "retract" (area = bore minus rod); the other chamber is open to tank (gauge 0), no relief valve unless `reliefValve` is given, no leakage unless `leakageLpmPerMPa` is given; the bulk modulus is constant (entrained air is ignored). ' +
    'Chamber law (compressible, implicit midpoint step): dp/dt = (bulkModulusPa / V) (Q - Q_leak - Q_relief - dV/dt), Q_leak = leakage x p (0 by default), Q_relief = slope x max(0, p - cracking pressure) (0 by default), V = the volume of the stepped chamber (meter_in: deadVolumeCm3 + driven area x travel of the driven chamber; meter_out: returnDeadVolumeCm3 + outlet area x travel of the outlet chamber; regenerative: deadVolumeCm3 + returnDeadVolumeCm3 + cap area x travel + annulus area x (stroke - travel), dV/dt = rod area x speed), Q = opening x Cd x orificeAreaMm2 x sqrt(2 |supply - p| / density) in the direction of the pressure difference (back to the supply for an overrunning load); ' +
    'force on the piston = driven area x p, along the extension direction for "extend" and against it for "retract". The pressure never falls below tank: a pull faster than the valve feeds opens a void that the valve refills at tank pressure (HYD_CAVITATION warns, mass is conserved) and rises to the supply at most unless the load overruns (HYD_OVERPRESSURE). ' +
    '`leakageLpmPerMPa` (optional, >= 0) is the laminar leakage of the driven chamber to tank in L/min per MPa of gauge pressure (EXTERNAL leakage to tank of the stepped chamber: the driven chamber for meter_in, the outlet or the joined chamber for meter_out and regenerative, where the leakage and the relief valve belong; leakage ACROSS the piston to the other chamber is `pistonSealLeakageLpmPerMPa` in every circuit, do not put it here too): Q_leak = leakage x p; the loss leakage x p² is booked in the ledger entry orifice_loss and reported as data.hydraulics[id].energy.leakageLossJ. ' +
    '`circuit` "meter_in" (default) puts the valve between the supply and the feeding chamber; "meter_out" connects the supply to the feeding chamber directly (it stays at `supplyPressurePa`) and puts the valve on the RETURN line of the other chamber (the annulus when extending, the cap when retracting), which discharges to tank through it: the outlet chamber pressure p (the simulated state; `initialPressurePa`, leakage and `reliefValve` belong to it) is set by the load, F = supply x A_in - p x A_out along the extension, so an overrunning load raises p and the valve holds it where meter-in would cavitate (data.hydraulics[id].circuit names it; pressure / flow / void series are those of the outlet chamber). `circuit` "regenerative" (direction "extend" only, else HYD_MODE_INVALID) routes the annulus to the cap side: one pressure p in both chambers, fed through the valve, F = p x (cap - annulus area) = p x rod area and the extension speed Q / rod area (faster than meter-in by cap area / rod area at the same flow, but needing ps >= F / rod area; the chamber volume is cap + annulus, `returnDeadVolumeCm3` is the annulus volume at full extension). `returnDeadVolumeCm3` is REQUIRED for meter_out and regenerative (no default; HYD_MODE_INVALID without it): the volume of the opposite chamber (the outlet chamber for meter_out, the annulus at full extension for regenerative) at the stroke end where it is smallest; the step limit uses it. ' +
    '`reliefValve` (optional) is a relief valve of the driven chamber to tank: closed below `crackingPressurePa`, above it a linear flow `flowLpmPerMPa` (L/min per MPa) x (p - cracking pressure); it holds the chamber near the cracking pressure when an overrunning or blocked load pushes it up (the HYD_OVERPRESSURE warning then names it); the loss p x Q_relief is booked in orifice_loss and reported as energy.reliefLossJ. ' +
    'The valve opening (0 closed .. 1 the full `orificeAreaMm2`) is a constant `opening` or a stored profile `valveProfile` (add_motion_profile quantity "opening", unit fraction or %, evaluated at the step midpoint); change it later with set_hydraulic_valve. ' +
    'Every engineering number is required (no defaults): bore, rod, stroke, supply pressure, orifice area and Cd (0.6-0.7 sharp-edged), oil density (mineral oil about 850 kg/m³), bulk modulus (oil in a steel line about 1e9 Pa) and the dead volume of the driven chamber (hose included, at the stroke end where it is smallest). ' +
    '`initialExtensionMm` places the piston in its stroke at t = 0 and `extendsAlong` says whether the rod extends along the joint axis ("positive") or against it; `initialPressurePa` (default tank, 0) sets the chamber pressure at t = 0 (give the load pressure to start in equilibrium under a held load). ' +
    'Give `source` (where the oil / orifice data come from; without one results are flagged HYD_PARAM_UNSOURCED). The cylinder has no end stops: a stroke overrun warns HYD_STROKE_EXCEEDED, so add stops with set_joint_physics. ' +
    'simulate_motion then reports data.hydraulics[id] (peaks, finals, the chamber natural frequency, supply / orifice / compression / piston-work energy, with detail "drives" the pressure, flow, force, speed and power series) and the energy ledger entries hydraulic_input, orifice_loss and fluid_compression. ' +
    'The step must satisfy omega x dt <= 0.1 with omega = sqrt(bulkModulus x area² / (volume x mass)) on the carried mass, with area / volume = meter_in: driven area / deadVolumeCm3; meter_out: outlet area / returnDeadVolumeCm3; regenerative: rod area / (deadVolumeCm3 + returnDeadVolumeCm3 + annulus area x stroke); a coarser step is refused with DRV_STEP_TOO_COARSE and the automatic step halves on it (a step given explicitly is not changed). `supplyCheckValve` stops an overrunning load driving oil back to the supply (meter_in / regenerative / meter_out with inletCompressibility); `pumpFlowLimitLpm` saturates the supply flow (same circuits); `pistonSealLeakageLpmPerMPa` leaks across the piston (meter_out: from the supply side). `inletCompressibility` (meter_out only, default false = the feeding chamber stays at `supplyPressurePa`, the earlier result bit for bit) makes the feeding chamber a second pressure state: volume `deadVolumeCm3` + (cap area x travel when extending, annulus area x (stroke - travel) when retracting), the same `bulkModulusPa`, fed from the supply through an orifice of `inletOrificeAreaMm2` (default `orificeAreaMm2`, always fully open, same Cd and density: a line of that size drops (Q / (Cd A sqrt(2 / density)))² below the supply, so give a larger area for a stiff line) and F = A_in x p_in - A_out x p_out (extension direction for "extend"); the two chambers are solved together each step (coupled through the piston velocity and `pistonSealLeakageLpmPerMPa`), both cavitate at tank pressure, and the step limit uses the hydraulic spring omega² = bulkModulus x (A_in² / deadVolume + A_out² / returnDeadVolume) / mass (a blocked cylinder rings at that frequency). It lifts the meter_out refusals: `supplyCheckValve` and `pumpFlowLimitLpm` then act on the inlet (a falling inlet pressure under a pump limit is modelled). data.hydraulics[id].inlet and series.inletPressurePa / inletFlowM3s report the feeding chamber (the pressure, flow and void series stay those of the outlet). Not modelled: end-of-stroke cushions. Lengths mm, areas mm², volumes cm³, pressures Pa (1 MPa = 1e6). Returns the cylinder id in affected[0].',
  params: z.object({
    joint: z.string().describe('Id of the prismatic dynamics joint the piston rod moves along.'),
    boreMm: z.number().positive().describe('Cylinder bore diameter, mm.'),
    rodDiameterMm: z.number().positive().describe('Rod diameter, mm (smaller than the bore): the annulus area is bore minus rod.'),
    strokeMm: z.number().positive().describe('Stroke, mm: the travel between the retracted and the extended end.'),
    initialExtensionMm: z.number().min(0).describe('Rod extension at t = 0, mm, from 0 (retracted) to strokeMm.'),
    extendsAlong: z
      .enum(['positive', 'negative'])
      .describe('Whether extending the rod moves the joint along its axis ("positive") or against it ("negative").'),
    direction: z
      .enum(['extend', 'retract'])
      .describe('Chamber the supply feeds through the valve: "extend" = cap side (bore area), "retract" = annulus (bore minus rod).'),
    supplyPressurePa: z.number().positive().describe('Constant supply (pump / accumulator) pressure, Pa gauge: 10 MPa = 1e7.'),
    orificeAreaMm2: z.number().positive().describe('Flow area of the valve when fully open, mm².'),
    dischargeCoefficient: z.number().positive().max(1).describe('Orifice discharge coefficient Cd (0.6 to 0.7 for a sharp-edged orifice).'),
    oilDensityKgM3: z.number().positive().describe('Fluid density, kg/m³ (mineral oil about 850).'),
    bulkModulusPa: z
      .number()
      .positive()
      .describe('Effective bulk modulus of the oil in its chamber and hose, Pa (mineral oil in a steel line about 1e9).'),
    deadVolumeCm3: z
      .number()
      .positive()
      .describe('Volume of the driven chamber including hose at the stroke end where that chamber is smallest, cm³.'),
    valveProfile: z
      .string()
      .optional()
      .describe('Id of an `opening` profile (add_motion_profile): the spool opening 0..1 over time. Give this OR `opening`.'),
    opening: z
      .number()
      .gt(0)
      .max(1)
      .optional()
      .describe('Constant spool opening in (0, 1] (1 = the whole orificeAreaMm2). Give this OR `valveProfile`.'),
    leakageLpmPerMPa: z
      .number()
      .min(0)
      .optional()
      .describe(
        'Laminar EXTERNAL leakage of the driven chamber to tank, L/min per MPa of gauge pressure (Q_leak = leakage x p); leakage across the piston is pistonSealLeakageLpmPerMPa. Default 0 (no leakage).',
      ),
    reliefValve: z
      .object({
        crackingPressurePa: z
          .number()
          .positive()
          .describe(
            'Gauge pressure at which the relief valve starts to open, Pa. Meter_in / regenerative: above the supply to protect the line; meter_out: above A_in x supply / A_out (the holding pressure of a static load), or it opens at rest.',
          ),
        flowLpmPerMPa: z
          .number()
          .positive()
          .describe('Slope of the relief flow above the cracking pressure, L/min per MPa of overpressure.'),
      })
      .optional()
      .describe('Relief valve of the driven chamber to tank: flow = flowLpmPerMPa x max(0, p - crackingPressurePa). Default none.'),
    inletCompressibility: z
      .boolean()
      .optional()
      .describe(
        'circuit meter_out only (else HYD_MODE_INVALID): true makes the feeding chamber a second compressible pressure state (volume deadVolumeCm3 + travel, fed from the supply through inletOrificeAreaMm2) instead of holding it at supplyPressurePa (it starts at supplyPressurePa at t = 0); required for supplyCheckValve / pumpFlowLimitLpm on meter_out. Default false.',
      ),
    inletOrificeAreaMm2: z
      .number()
      .positive()
      .optional()
      .describe(
        'Flow area of the supply-to-feeding-chamber orifice, mm², always fully open (needs inletCompressibility true, else HYD_MODE_INVALID). Default orificeAreaMm2. The line drops (Q / (Cd x area x sqrt(2 / density)))² below the supply: use a large area for a stiff supply.',
      ),
    pistonSealLeakageLpmPerMPa: z
      .number()
      .min(0)
      .optional()
      .describe(
        'Laminar piston-seal leakage between the two chambers, L/min per MPa of the pressure DIFFERENCE: Q = G (p_chamber - p_other). meter_in: the other chamber is at tank (the same law as leakageLpmPerMPa, booked apart); meter_out: the other chamber is the feeding side at the supply pressure, so a blocked cylinder creeps back. Refused (HYD_MODE_INVALID) with circuit regenerative when > 0. Default 0.',
      ),
    supplyCheckValve: z
      .object({
        crackingPressurePa: z
          .number()
          .min(0)
          .describe(
            'Pressure the check takes while it passes flow, Pa (0 = ideal diode). It opens when supply minus chamber pressure exceeds it.',
          ),
      })
      .optional()
      .describe(
        'Check valve at the supply (circuit meter_in, regenerative, or meter_out with inletCompressibility true, else HYD_MODE_INVALID): oil flows into the cylinder only, so an overrunning load cannot push oil back to the supply and the cylinder holds apart from leakage. Default none.',
      ),
    pumpFlowLimitLpm: z
      .number()
      .positive()
      .optional()
      .describe(
        'Pump flow limit, L/min (circuit meter_in, regenerative, or meter_out with inletCompressibility true, else HYD_MODE_INVALID): a fixed-displacement pump with a relief at supplyPressurePa. The flow into the cylinder is min(valve flow, limit); the surplus goes over the pump relief (energy.pumpReliefLossJ). Default none (unlimited supply).',
      ),
    circuit: z
      .enum(['meter_in', 'meter_out', 'regenerative'])
      .optional()
      .describe(
        'Circuit: "meter_in" (default, valve on the supply to the feeding chamber), "meter_out" (valve on the return line of the other chamber, which discharges to tank through it) or "regenerative" (extend only: annulus joined to the cap side, F = p x rod area).',
      ),
    returnDeadVolumeCm3: z
      .number()
      .positive()
      .optional()
      .describe(
        'meter_out / regenerative: volume of the opposite chamber (the one opposite the feeding chamber, hose included) at the stroke end where it is smallest, cm³. REQUIRED for circuit meter_out and regenerative (HYD_MODE_INVALID without it), ignored for meter_in.',
      ),
    initialPressurePa: z.number().min(0).optional().describe('Gauge pressure of the driven chamber at t = 0, Pa. Default 0 (tank).'),
    source: sourceSchema
      .optional()
      .describe('Where the oil, orifice and cylinder numbers come from; without one results are flagged HYD_PARAM_UNSOURCED.'),
    id: z.string().optional().describe('Optional explicit cylinder id.'),
  }),
  run: (doc, params): CommandResult => {
    const fail = failer(doc, NAME);
    const dynamics = dynamicsOf(doc);
    const joint = dynamics.joints[params.joint];
    if (joint === undefined || joint.kind !== 'prismatic')
      return codedRejection(
        doc,
        NAME,
        'HYD_JOINT_INVALID',
        joint === undefined
          ? `joint '${params.joint}' not found`
          : `joint '${params.joint}' is ${joint.kind}; a hydraulic cylinder moves a prismatic joint`,
        REMEDY['HYD_JOINT_INVALID'] ?? '',
        [params.joint],
      );
    if (params.rodDiameterMm >= params.boreMm || params.initialExtensionMm > params.strokeMm)
      return codedRejection(
        doc,
        NAME,
        'HYD_GEOMETRY_INVALID',
        params.rodDiameterMm >= params.boreMm
          ? `the rod (${params.rodDiameterMm} mm) is not smaller than the bore (${params.boreMm} mm)`
          : `initialExtensionMm ${params.initialExtensionMm} is beyond the ${params.strokeMm} mm stroke`,
        REMEDY['HYD_GEOMETRY_INVALID'] ?? '',
      );
    if (params.circuit === 'regenerative' && params.direction !== 'extend')
      return codedRejection(
        doc,
        NAME,
        'HYD_MODE_INVALID',
        `the regenerative circuit extends only, direction is '${params.direction}'`,
        REMEDY['HYD_MODE_INVALID'] ?? '',
      );
    if (params.circuit !== undefined && params.circuit !== 'meter_in' && params.returnDeadVolumeCm3 === undefined)
      return codedRejection(
        doc,
        NAME,
        'HYD_MODE_INVALID',
        `circuit '${params.circuit}' needs returnDeadVolumeCm3`,
        REMEDY['HYD_RETURN_VOLUME_MISSING'] ?? '',
      );
    if (params.circuit === 'regenerative' && params.pistonSealLeakageLpmPerMPa !== undefined && params.pistonSealLeakageLpmPerMPa > 0)
      return codedRejection(
        doc,
        NAME,
        'HYD_MODE_INVALID',
        'a regenerative circuit has one joined chamber: there is no piston seal between two',
        REMEDY['HYD_MODE_INVALID'] ?? '',
      );
    const inletProblem = inletModeProblem(params);
    if (inletProblem !== null) return codedRejection(doc, NAME, 'HYD_MODE_INVALID', inletProblem, REMEDY['HYD_MODE_INVALID'] ?? '');
    const valve = valveOf(dynamics, params);
    if (typeof valve === 'string') return codedRejection(doc, NAME, 'HYD_PROFILE_INVALID', valve, REMEDY['HYD_PROFILE_INVALID'] ?? '');
    const id = idOrNext(params.id, 'hyd');
    if (idTakenInDynamicsOrFlight(doc, id)) return fail(`id '${id}' is already used`);
    const cylinder: HydraulicCylinder = {
      id,
      joint: params.joint,
      boreMm: params.boreMm,
      rodDiameterMm: params.rodDiameterMm,
      strokeMm: params.strokeMm,
      initialExtensionMm: params.initialExtensionMm,
      extendsAlong: params.extendsAlong,
      direction: params.direction,
      supplyPressurePa: params.supplyPressurePa,
      orificeAreaMm2: params.orificeAreaMm2,
      dischargeCoefficient: params.dischargeCoefficient,
      oilDensityKgM3: params.oilDensityKgM3,
      bulkModulusPa: params.bulkModulusPa,
      deadVolumeCm3: params.deadVolumeCm3,
      valve,
      ...(params.initialPressurePa === undefined ? {} : { initialPressurePa: params.initialPressurePa }),
      ...(params.leakageLpmPerMPa === undefined ? {} : { leakageLpmPerMPa: params.leakageLpmPerMPa }),
      ...(params.reliefValve === undefined ? {} : { reliefValve: params.reliefValve }),
      ...(params.pistonSealLeakageLpmPerMPa === undefined ? {} : { pistonSealLeakageLpmPerMPa: params.pistonSealLeakageLpmPerMPa }),
      ...(params.supplyCheckValve === undefined ? {} : { supplyCheckValve: params.supplyCheckValve }),
      ...(params.pumpFlowLimitLpm === undefined ? {} : { pumpFlowLimitLpm: params.pumpFlowLimitLpm }),
      ...(params.inletCompressibility === true ? { inletCompressibility: true } : {}),
      ...(params.inletOrificeAreaMm2 === undefined ? {} : { inletOrificeAreaMm2: params.inletOrificeAreaMm2 }),
      ...(params.circuit === undefined ? {} : { circuit: params.circuit }),
      ...(params.returnDeadVolumeCm3 === undefined ? {} : { returnDeadVolumeCm3: params.returnDeadVolumeCm3 }),
      ...(params.source === undefined ? {} : { source: toSource(params.source) }),
    };
    const area = (Math.PI / 4) * (params.direction === 'extend' ? params.boreMm ** 2 : params.boreMm ** 2 - params.rodDiameterMm ** 2);
    return changed(
      withDynamics(doc, { ...dynamics, hydraulicCylinders: { ...dynamics.hydraulicCylinders, [id]: cylinder } }),
      `${NAME}: '${id}' on joint '${params.joint}' — ${params.direction} through a ${params.orificeAreaMm2} mm² valve (${describeValve(valve)}) from ${(params.supplyPressurePa / 1e6).toPrecision(4)} MPa, ` +
        `driven area ${area.toPrecision(5)} mm², stroke ${params.strokeMm} mm, ${params.source === undefined ? 'unsourced' : `source ${params.source.name} grade ${params.source.grade}`}.`,
      [id],
    );
  },
});

/**
 * @affects replaces the valve of 1 hydraulic cylinder in doc.dynamics.hydraulicCylinders (affected: [cylinderId])
 * @invariant exactly one of valveProfile (an `opening` profile) and opening in (0, 1]
 * @failure unknown cylinder, both or neither valve, unknown profile or one that is not an opening profile (HYD_PROFILE_INVALID) -> no-op
 */
export const setHydraulicValve = defineCommand({
  name: 'set_hydraulic_valve',
  description:
    'Change the valve command of a hydraulic cylinder (add_hydraulic_cylinder): a constant `opening` in (0, 1] or a stored `valveProfile` (add_motion_profile quantity "opening", unit fraction or %, the spool opening 0..1 over time, held at its end value afterwards). Give exactly one. Returns the cylinder id in affected[0].',
  params: z.object({
    cylinder: z.string().describe('Id of the hydraulic cylinder.'),
    valveProfile: z.string().optional().describe('Id of an `opening` profile. Give this OR `opening`.'),
    opening: z.number().gt(0).max(1).optional().describe('Constant spool opening in (0, 1]. Give this OR `valveProfile`.'),
  }),
  run: (doc: CadDocument, params): CommandResult => {
    const dynamics = dynamicsOf(doc);
    const cylinder = dynamics.hydraulicCylinders?.[params.cylinder];
    if (cylinder === undefined) return failer(doc, 'set_hydraulic_valve')(`hydraulic cylinder '${params.cylinder}' not found`);
    const valve = valveOf(dynamics, params);
    if (typeof valve === 'string')
      return codedRejection(doc, 'set_hydraulic_valve', 'HYD_PROFILE_INVALID', valve, REMEDY['HYD_PROFILE_INVALID'] ?? '');
    return changed(
      withDynamics(doc, { ...dynamics, hydraulicCylinders: { ...dynamics.hydraulicCylinders, [cylinder.id]: { ...cylinder, valve } } }),
      `set_hydraulic_valve: '${cylinder.id}' now has ${describeValve(valve)}.`,
      [cylinder.id],
    );
  },
});
