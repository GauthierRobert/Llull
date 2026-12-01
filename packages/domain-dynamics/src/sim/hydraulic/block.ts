/**
 * The `ActuatorBlock` of a document's hydraulic cylinders (PHY-23 DRV-V1): every cylinder is one chamber pressure in `aux` (plus the outputs of its last step),
 * advanced once per physics step with the implicit-midpoint chamber law (`chamber.ts`) at the same midpoint state the engine gives every actuator, and a ledger
 * of the supply energy, the orifice loss and the compression energy.
 */

import type { ActuatorBlock } from '@core/dynamics/physicsEngine';
import { compileProfile, isProfileRefusal, profileUnitScale, type CompiledProfile } from '@core/geometry/motionProfile';
import type { HydraulicCylinder } from '@core/model/hydraulics';
import type { DynamicsModel } from '@core/model/dynamics';
import { elementAt } from '@lib/elementAt';
import { HYD_CAVITATION_FLOOR, stepChamber, type ChamberStep, type ChamberStepInput } from './chamber';
import { circuitGeometry, inletGeometry, type CircuitGeometry, type CircuitShape } from './circuit';
import { pairBooks, stepTwoChambers } from './twoChamber';

export const HYD_AUX = {
  pressure: 0,
  flow: 1,
  force: 2,
  supplyPower: 3,
  lossPower: 4,
  volume: 5,
  opening: 6,
  extension: 7,
  cavitated: 8,
  speed: 9,
  void: 10,
  maxPressure: 11,
  leakFlow: 12,
  leakageLossJ: 13,
  reliefFlow: 14,
  reliefLossJ: 15,
  sealFlow: 16,
  sealLossJ: 17,
  pumpReliefLossJ: 18,
  inletPressure: 19,
  inletFlow: 20,
  inletVoid: 21,
  inletMaxPressure: 22,
} as const;
const HYD_AUX_SIZE = 23;
/** L/min per MPa to m³/s per Pa. */
const LPM_PER_MPA = 1e-3 / 60 / 1e6;
/** L/min to m³/s. */
const LPM = 1e-3 / 60;
/** Ledger entries per cylinder: supply energy in, orifice loss, compression (stored). */
const LEDGER_PER_CYLINDER = 3;

/** Largest ω_n·Δt the chamber-on-mass oscillator is integrated at: measured on a ζ = 0.005 chamber over 23 periods the velocity differs from a 20 µs reference by 0.6 % of its peak at 0.036, 10 % at 0.14 (second order); stable beyond 1. */
const MAX_CHAMBER_OMEGA_DT = 0.1;

export interface HydraulicRefusal {
  readonly code: 'HYD_JOINT_INVALID' | 'HYD_PROFILE_INVALID' | 'HYD_MODE_INVALID' | 'DRV_STEP_TOO_COARSE';
  readonly error: string;
}

export interface HydraulicContext {
  readonly timestep: number;
  /** kg (prismatic joint) about the joint: bodies it carries + armature, or undefined when the joint cannot move. */
  readonly inertiaOf: (joint: string) => number | undefined;
  /** -1 when the engine's coordinate of the joint runs against the stored axis (loop-flipped tree joint), else 1. */
  readonly signOf: (joint: string) => number;
  /** Where this block's slots start in the merged `aux`. */
  readonly auxOffset: number;
}

/** A cylinder ready to run: SI numbers, resolved valve, where its state lives. */
export interface HydraulicRuntime extends CircuitShape {
  /** Index of the cylinder's first slot in the merged `aux`. */
  readonly base: number;
  /** Leakage coefficient of the driven chamber to tank, m³/s per Pa. */
  readonly leakM3sPerPa: number;
  /** Relief valve of the driven chamber in SI (m³/s per Pa above the cracking pressure), or null. */
  readonly relief: { readonly crackingPa: number; readonly m3sPerPa: number } | null;
  /** Piston-seal conductance to the opposite chamber, m³/s per Pa (0 = none). */
  readonly sealM3sPerPa: number;
  /** Cracking pressure of the check valve at the supply, Pa, or null. */
  readonly checkCrackingPa: number | null;
  /** Pump flow limit, m³/s, or null. */
  readonly pumpMaxM3s: number | null;
  /** meter_out with `inletCompressibility`: flow coefficient of the supply-to-feeding-chamber orifice, opening · Cd · Av · sqrt(2 / rho) at full opening, m³/s per sqrt(Pa); null = the feeding chamber is held at the supply. */
  readonly inletCoefficient: number | null;
  /** Rod extension per unit of the engine's joint coordinate: +1 / -1. */
  readonly extensionSign: number;
  readonly valve:
    | { readonly kind: 'constant'; readonly opening: number }
    | { readonly kind: 'profile'; readonly profile: CompiledProfile; readonly scale: number };
  /** ω_n of the chamber at its smallest volume on the joint inertia, rad/s. */
  readonly omega: number;
}

export interface HydraulicBuild {
  readonly block: ActuatorBlock;
  readonly runs: readonly HydraulicRuntime[];
}

const refusal = (code: HydraulicRefusal['code'], error: string): HydraulicRefusal => ({ code, error });
const isHydraulicRefusal = (value: unknown): value is HydraulicRefusal =>
  typeof value === 'object' && value !== null && 'code' in value && 'error' in value;

const circleArea = (diameterM: number): number => (Math.PI * diameterM * diameterM) / 4;

function resolveValve(dynamics: DynamicsModel, cylinder: HydraulicCylinder): HydraulicRuntime['valve'] | HydraulicRefusal {
  if ('opening' in cylinder.valve) return { kind: 'constant', opening: cylinder.valve.opening };
  const stored = dynamics.profiles?.[cylinder.valve.profile];
  if (stored === undefined)
    return refusal('HYD_PROFILE_INVALID', `valve of '${cylinder.id}': profile '${cylinder.valve.profile}' not found`);
  if (stored.quantity !== 'opening')
    return refusal('HYD_PROFILE_INVALID', `valve of '${cylinder.id}' needs an opening profile, '${stored.id}' is ${stored.quantity}`);
  const compiled = compileProfile(stored);
  if (isProfileRefusal(compiled)) return refusal('HYD_PROFILE_INVALID', `profile '${stored.id}': ${compiled.code} — ${compiled.error}`);
  const scale = profileUnitScale('opening', stored.unit);
  if (scale === null) return refusal('HYD_PROFILE_INVALID', `profile '${stored.id}': unit '${stored.unit}' is not an opening unit`);
  return { kind: 'profile', profile: compiled, scale };
}

/** Area (m²) the piston force acts on and smallest volume (m³) of the chamber the compressible law steps, for the chamber natural frequency. */
function steppedChamber(
  cylinder: HydraulicCylinder,
  shape: { capAreaM2: number; drivenAreaM2: number; outletAreaM2: number; deadVolumeM3: number; returnDeadVolumeM3: number },
): readonly [number, number] {
  if (cylinder.circuit === 'meter_out') return [shape.outletAreaM2, shape.returnDeadVolumeM3];
  if (cylinder.circuit === 'regenerative')
    return [
      shape.capAreaM2 - shape.outletAreaM2,
      shape.deadVolumeM3 + shape.returnDeadVolumeM3 + shape.outletAreaM2 * (cylinder.strokeMm / 1000),
    ];
  return [shape.drivenAreaM2, shape.deadVolumeM3];
}

function runtimeOf(
  dynamics: DynamicsModel,
  cylinder: HydraulicCylinder,
  context: HydraulicContext,
  index: number,
): HydraulicRuntime | HydraulicRefusal {
  const joint = dynamics.joints[cylinder.joint];
  if (joint === undefined || joint.kind !== 'prismatic')
    return refusal(
      'HYD_JOINT_INVALID',
      `hydraulic cylinder '${cylinder.id}': joint '${cylinder.joint}' is not a prismatic joint of the model`,
    );
  const mass = context.inertiaOf(cylinder.joint);
  if (mass === undefined || !(mass > 0))
    return refusal('HYD_JOINT_INVALID', `hydraulic cylinder '${cylinder.id}': joint '${cylinder.joint}' cannot move or carries no mass`);
  const valve = resolveValve(dynamics, cylinder);
  if (isHydraulicRefusal(valve)) return valve;
  const capAreaM2 = circleArea(cylinder.boreMm / 1000);
  const drivenAreaM2 = cylinder.direction === 'extend' ? capAreaM2 : capAreaM2 - circleArea(cylinder.rodDiameterMm / 1000);
  const deadVolumeM3 = cylinder.deadVolumeCm3 * 1e-6;
  const outletAreaM2 = cylinder.direction === 'extend' ? capAreaM2 - circleArea(cylinder.rodDiameterMm / 1000) : capAreaM2;
  if (cylinder.returnDeadVolumeCm3 === undefined && cylinder.circuit !== undefined && cylinder.circuit !== 'meter_in')
    return refusal('HYD_MODE_INVALID', `hydraulic cylinder '${cylinder.id}': circuit '${cylinder.circuit}' needs returnDeadVolumeCm3`);
  const seal = cylinder.pistonSealLeakageLpmPerMPa;
  if (cylinder.circuit === 'regenerative' && seal !== undefined && seal > 0)
    return refusal(
      'HYD_MODE_INVALID',
      `hydraulic cylinder '${cylinder.id}': a regenerative circuit has one joined chamber, there is no piston seal between two`,
    );
  const inlet = cylinder.inletCompressibility === true;
  if ((inlet || cylinder.inletOrificeAreaMm2 !== undefined) && cylinder.circuit !== 'meter_out')
    return refusal('HYD_MODE_INVALID', `hydraulic cylinder '${cylinder.id}': inletCompressibility needs circuit 'meter_out'`);
  if (cylinder.inletOrificeAreaMm2 !== undefined && !inlet)
    return refusal('HYD_MODE_INVALID', `hydraulic cylinder '${cylinder.id}': inletOrificeAreaMm2 needs inletCompressibility true`);
  if (cylinder.circuit === 'meter_out' && !inlet && (cylinder.supplyCheckValve !== undefined || cylinder.pumpFlowLimitLpm !== undefined))
    return refusal(
      'HYD_MODE_INVALID',
      `hydraulic cylinder '${cylinder.id}': supplyCheckValve and pumpFlowLimitLpm act on the flow into the feeding chamber; on meter_out that chamber is held at the supply unless inletCompressibility is true`,
    );
  // meter_in never reads it: NaN would show a use
  const returnDeadVolumeM3 = (cylinder.returnDeadVolumeCm3 === undefined ? Number.NaN : cylinder.returnDeadVolumeCm3) * 1e-6;
  const [steppedAreaM2, steppedVolumeM3] = steppedChamber(cylinder, {
    capAreaM2,
    drivenAreaM2,
    outletAreaM2,
    deadVolumeM3,
    returnDeadVolumeM3,
  });
  // without the field the expression is the earlier one, operation for operation (the reported frequency and the step-limit boundary stay bit for bit)
  const omega = inlet
    ? Math.sqrt(
        ((cylinder.bulkModulusPa * steppedAreaM2 * steppedAreaM2) / steppedVolumeM3 +
          (cylinder.bulkModulusPa * drivenAreaM2 * drivenAreaM2) / deadVolumeM3) /
          mass,
      )
    : Math.sqrt((cylinder.bulkModulusPa * steppedAreaM2 * steppedAreaM2) / (steppedVolumeM3 * mass));
  if (omega * context.timestep > MAX_CHAMBER_OMEGA_DT)
    return refusal(
      'DRV_STEP_TOO_COARSE',
      `hydraulic cylinder '${cylinder.id}' has a chamber natural frequency of ${(omega / (2 * Math.PI)).toPrecision(4)} Hz at its dead volume on ${mass.toPrecision(4)} kg: ` +
        `the timestep ${context.timestep} s must satisfy ω·Δt <= ${MAX_CHAMBER_OMEGA_DT} (at most ${(MAX_CHAMBER_OMEGA_DT / omega).toPrecision(3)} s); lower the timestep or raise ${cylinder.circuit === 'meter_out' ? `returnDeadVolumeCm3${inlet ? ' or deadVolumeCm3' : ''}` : 'deadVolumeCm3 (or returnDeadVolumeCm3 when regenerative)'}`,
    );
  return {
    cylinder,
    base: context.auxOffset + index * HYD_AUX_SIZE,
    drivenAreaM2,
    capAreaM2,
    strokeM: cylinder.strokeMm / 1000,
    deadVolumeM3,
    outletAreaM2,
    returnDeadVolumeM3,
    leakM3sPerPa: cylinder.leakageLpmPerMPa === undefined ? 0 : cylinder.leakageLpmPerMPa * LPM_PER_MPA,
    sealM3sPerPa: seal === undefined ? 0 : seal * LPM_PER_MPA,
    checkCrackingPa: cylinder.supplyCheckValve === undefined ? null : cylinder.supplyCheckValve.crackingPressurePa,
    pumpMaxM3s: cylinder.pumpFlowLimitLpm === undefined ? null : cylinder.pumpFlowLimitLpm * LPM,
    inletCoefficient: inlet
      ? coefficientOf(cylinder, cylinder.inletOrificeAreaMm2 === undefined ? cylinder.orificeAreaMm2 : cylinder.inletOrificeAreaMm2)
      : null,
    relief:
      cylinder.reliefValve === undefined
        ? null
        : { crackingPa: cylinder.reliefValve.crackingPressurePa, m3sPerPa: cylinder.reliefValve.flowLpmPerMPa * LPM_PER_MPA },
    extensionSign: (cylinder.extendsAlong === 'positive' ? 1 : -1) * context.signOf(cylinder.joint),
    valve,
    omega,
  };
}

/** opening 1 · Cd · Av · sqrt(2 / rho) of an orifice of `areaMm2`, m³/s per sqrt(Pa). */
const coefficientOf = (cylinder: HydraulicCylinder, areaMm2: number): number =>
  cylinder.dischargeCoefficient * areaMm2 * 1e-6 * Math.sqrt(2 / cylinder.oilDensityKgM3);

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** Spool opening 0..1 at time t. */
function openingAt(run: HydraulicRuntime, time: number): number {
  const raw = run.valve.kind === 'constant' ? run.valve.opening : run.valve.profile.evaluate(time).value * run.valve.scale;
  return clamp(raw, 0, 1);
}

const isCavitated = (step: ChamberStep, volume: number): boolean => step.cavitated && step.voidM3 > HYD_CAVITATION_FLOOR * volume;

interface RunInputs {
  readonly held: number;
  readonly rate: number;
  readonly inStroke: boolean;
  readonly dt: number;
  readonly opening: number;
  readonly pressurePa: number;
  readonly voidM3: number;
  readonly inletPressurePa: number;
  readonly inletVoidM3: number;
}

interface AdvancedRun {
  /** The stepped chamber (meter_in: the driven one; meter_out: the outlet; regenerative: the joined one). */
  readonly step: ChamberStep;
  /** The feeding chamber of a meter_out cylinder with `inletCompressibility`, else null. */
  readonly inlet: ChamberStep | null;
  readonly inletVolumeM3: number;
  readonly force: number;
  readonly supplyJ: number;
  readonly lossJ: number;
  readonly compressionJ: number;
  readonly sealLossJ: number;
  readonly pumpReliefLossJ: number;
}

/** One physics step of a cylinder: the chamber law of its stepped chamber (and of the feeding chamber with `inletCompressibility`), the force on the piston and the energy of the step. */
function advanceRun(run: HydraulicRuntime, geometry: CircuitGeometry, input: RunInputs): AdvancedRun {
  const { cylinder } = run;
  const { dt } = input;
  const outletInput: ChamberStepInput = {
    pressurePa: input.pressurePa,
    supplyPa: geometry.chamberSupplyPa,
    flowCoefficient:
      input.opening * cylinder.dischargeCoefficient * cylinder.orificeAreaMm2 * 1e-6 * Math.sqrt(2 / cylinder.oilDensityKgM3),
    bulkModulusPa: cylinder.bulkModulusPa,
    volumeM3: geometry.volumeM3,
    volumeRateM3s: geometry.volumeRateM3s,
    voidM3: input.voidM3,
    dt,
    leakM3sPerPa: run.leakM3sPerPa,
    ...(run.relief === null ? {} : { relief: run.relief }),
  };
  if (run.inletCoefficient !== null) {
    const feeding = inletGeometry(run, input.held, input.rate, input.inStroke);
    const pair = stepTwoChambers({
      inlet: {
        pressurePa: input.inletPressurePa,
        supplyPa: cylinder.supplyPressurePa,
        flowCoefficient: run.inletCoefficient,
        bulkModulusPa: cylinder.bulkModulusPa,
        volumeM3: feeding.volumeM3,
        volumeRateM3s: feeding.volumeRateM3s,
        voidM3: input.inletVoidM3,
        dt,
        ...(run.checkCrackingPa === null ? {} : { checkCrackingPa: run.checkCrackingPa }),
        ...(run.pumpMaxM3s === null ? {} : { pumpMaxM3s: run.pumpMaxM3s }),
      },
      outlet: outletInput,
      sealM3sPerPa: run.sealM3sPerPa,
    });
    const books = pairBooks(pair, dt, run.sealM3sPerPa > 0);
    return {
      step: pair.outlet,
      inlet: pair.inlet,
      inletVolumeM3: feeding.volumeM3,
      force: feeding.forceGainM2 * pair.inlet.midPressurePa + geometry.forceGainM2 * pair.outlet.midPressurePa,
      supplyJ: books.supplyJ,
      lossJ: books.lossJ,
      compressionJ: books.compressionJ,
      sealLossJ: books.sealLossJ,
      pumpReliefLossJ: pair.inlet.pumpReliefLossJ,
    };
  }
  const step = stepChamber({
    ...outletInput,
    ...(run.sealM3sPerPa > 0
      ? { seal: { m3sPerPa: run.sealM3sPerPa, otherPressurePa: cylinder.circuit === 'meter_out' ? cylinder.supplyPressurePa : 0 } }
      : {}),
    ...(run.checkCrackingPa === null ? {} : { checkCrackingPa: run.checkCrackingPa }),
    ...(run.pumpMaxM3s === null ? {} : { pumpMaxM3s: run.pumpMaxM3s }),
  });
  return {
    step,
    inlet: null,
    inletVolumeM3: 0,
    force: geometry.forceBaseN + geometry.forceGainM2 * step.midPressurePa,
    supplyJ: step.supplyJ + cylinder.supplyPressurePa * geometry.directSupplyFlowM3s * dt,
    lossJ: step.orificeLossJ + step.leakageLossJ + step.reliefLossJ + step.sealLossJ,
    compressionJ: step.compressionJ,
    sealLossJ: step.sealLossJ,
    pumpReliefLossJ: step.pumpReliefLossJ,
  };
}

/** The block of the document's hydraulic cylinders at step `context.timestep`, null when it has none, or the reason it cannot run. */
export function buildHydraulics(dynamics: DynamicsModel, context: HydraulicContext): HydraulicBuild | null | HydraulicRefusal {
  const cylinders = Object.values(dynamics.hydraulicCylinders ?? {});
  if (cylinders.length === 0) return null;
  const runs: HydraulicRuntime[] = [];
  for (const cylinder of cylinders) {
    const run = runtimeOf(dynamics, cylinder, context, runs.length);
    if (isHydraulicRefusal(run)) return run;
    runs.push(run);
  }
  const joints = [...new Set(runs.map((run) => run.cylinder.joint))];
  const aux0 = new Float64Array(runs.length * HYD_AUX_SIZE);
  runs.forEach((run, i) => {
    aux0[i * HYD_AUX_SIZE + HYD_AUX.pressure] = run.cylinder.initialPressurePa === undefined ? 0 : run.cylinder.initialPressurePa;
    aux0[i * HYD_AUX_SIZE + HYD_AUX.extension] = run.cylinder.initialExtensionMm / 1000;
    if (run.inletCoefficient !== null) aux0[i * HYD_AUX_SIZE + HYD_AUX.inletPressure] = run.cylinder.supplyPressurePa;
  });
  const block: ActuatorBlock = {
    size: runs.length * HYD_AUX_SIZE,
    aux0,
    joints,
    ledgerLayout: runs.flatMap((run) => [
      { element: run.cylinder.id, kind: 'hydraulic_input' as const },
      { element: run.cylinder.id, kind: 'orifice_loss' as const },
      { element: run.cylinder.id, kind: 'fluid_compression' as const },
    ]),
    advance: (state, previous, dt) => {
      const aux = previous.slice();
      const jointForces = new Float64Array(joints.length);
      const ledger = new Float64Array(runs.length * LEDGER_PER_CYLINDER);
      runs.forEach((run, i) => {
        const at = i * HYD_AUX_SIZE;
        const { cylinder } = run;
        const position = state.jointPosition[cylinder.joint] ?? Number.NaN;
        const velocity = state.jointVelocity[cylinder.joint] ?? Number.NaN;
        const extension = cylinder.initialExtensionMm / 1000 + run.extensionSign * position;
        const rate = run.extensionSign * velocity;
        const inStroke = extension >= 0 && extension <= run.strokeM;
        const held = clamp(extension, 0, run.strokeM);
        const geometry = circuitGeometry(run, held, rate, inStroke);
        const { volumeM3: volume } = geometry;
        const opening = openingAt(run, state.time);
        const advanced = advanceRun(run, geometry, {
          held,
          rate,
          inStroke,
          dt,
          opening,
          pressurePa: elementAt(aux, at + HYD_AUX.pressure),
          voidM3: elementAt(aux, at + HYD_AUX.void),
          inletPressurePa: elementAt(aux, at + HYD_AUX.inletPressure),
          inletVoidM3: elementAt(aux, at + HYD_AUX.inletVoid),
        });
        const { step, inlet, force, supplyJ, lossJ, compressionJ, sealLossJ } = advanced;
        const slot = joints.indexOf(cylinder.joint);
        jointForces[slot] = elementAt(jointForces, slot) + run.extensionSign * force;
        aux[at + HYD_AUX.pressure] = step.pressurePa;
        aux[at + HYD_AUX.flow] = step.flowM3s;
        aux[at + HYD_AUX.force] = force;
        aux[at + HYD_AUX.supplyPower] = supplyJ / dt;
        aux[at + HYD_AUX.lossPower] = lossJ / dt;
        aux[at + HYD_AUX.leakFlow] = step.leakFlowM3s;
        aux[at + HYD_AUX.leakageLossJ] = elementAt(aux, at + HYD_AUX.leakageLossJ) + step.leakageLossJ;
        aux[at + HYD_AUX.reliefFlow] = step.reliefFlowM3s;
        aux[at + HYD_AUX.reliefLossJ] = elementAt(aux, at + HYD_AUX.reliefLossJ) + step.reliefLossJ;
        aux[at + HYD_AUX.sealFlow] = step.sealFlowM3s;
        aux[at + HYD_AUX.sealLossJ] = elementAt(aux, at + HYD_AUX.sealLossJ) + sealLossJ;
        aux[at + HYD_AUX.pumpReliefLossJ] = elementAt(aux, at + HYD_AUX.pumpReliefLossJ) + advanced.pumpReliefLossJ;
        aux[at + HYD_AUX.volume] = volume;
        aux[at + HYD_AUX.opening] = opening;
        aux[at + HYD_AUX.extension] = extension;
        aux[at + HYD_AUX.cavitated] =
          elementAt(aux, at + HYD_AUX.cavitated) +
          (isCavitated(step, volume) || (inlet !== null && isCavitated(inlet, advanced.inletVolumeM3)) ? 1 : 0);
        if (inlet !== null) {
          aux[at + HYD_AUX.inletPressure] = inlet.pressurePa;
          aux[at + HYD_AUX.inletFlow] = inlet.flowM3s;
          aux[at + HYD_AUX.inletVoid] = inlet.voidM3;
          aux[at + HYD_AUX.inletMaxPressure] = Math.max(elementAt(aux, at + HYD_AUX.inletMaxPressure), inlet.pressurePa);
        }
        aux[at + HYD_AUX.speed] = rate;
        aux[at + HYD_AUX.void] = step.voidM3;
        aux[at + HYD_AUX.maxPressure] = Math.max(elementAt(aux, at + HYD_AUX.maxPressure), step.pressurePa);
        ledger[i * LEDGER_PER_CYLINDER] = supplyJ;
        ledger[i * LEDGER_PER_CYLINDER + 1] = lossJ;
        ledger[i * LEDGER_PER_CYLINDER + 2] = compressionJ;
      });
      return { aux, jointForces, bodyForces: [], ledger };
    },
  };
  return { block, runs };
}
