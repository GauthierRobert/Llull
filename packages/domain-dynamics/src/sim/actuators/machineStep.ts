/**
 * One physics step of a driven datasheet motor, by kind (PHY-23 TR-DRV-05..08): the electrical law maps the command (voltage, torque, step profile, supply)
 * and the midpoint shaft state to the torque on the motor shaft, the electrical power and the losses of the step. The caller turns the shaft torque into
 * a joint torque through the gearhead and records the slots; stepper state (field angle, lag, lost steps) lives in `aux`.
 */

import { elementAt } from '@lib/elementAt';
import { AUX } from './controller';
import { electricalStep } from './dcMotor';
import type { DriveRuntime } from './driveRuntime';
import { shaftTorqueFor, type MeshState } from './drivetrain';
import { inductionPoint, voltsPerHertz, type InductionParameters } from './induction';
import { pmsmOperatingPoint, type PmsmParameters } from './pmsm';
import { periodsLost, stepperTorque, type StepperParameters } from './stepper';
import { resistanceAt, stepThermal } from './thermal';

export interface StepInput {
  readonly run: DriveRuntime;
  readonly time: number;
  /** Motor-shaft speed (gear ratio × joint speed), rad/s. */
  readonly omegaMotor: number;
  /** Motor-shaft angle (gear ratio × joint position), rad. */
  readonly thetaMotor: number;
  /** The load on the motor's gear mesh. */
  readonly mesh: MeshState;
  /** The actuator state copy of this step: the step reads and writes the slots of its motor. */
  readonly aux: Float64Array;
  readonly dt: number;
}

export interface StepOutcome {
  /** Terminal / phase voltage of the record, V. */
  readonly volts: number;
  /** Current recorded at the end of the step (the winding state of a dc motor), A. */
  readonly current: number;
  readonly meanCurrent: number;
  /** N·m applied at the motor shaft over the step. */
  readonly shaftTorque: number;
  readonly powerW: number;
  readonly copperJ: number;
  readonly magneticJ: number;
  /** Entries after the shared five of `ledgerKindsOf(kind)` (stepper: rotor; induction: iron, rotor), J. */
  readonly extraJ: readonly number[];
  readonly limited: number;
  readonly clipped: number;
}

/** Value of the drive's profile at `time` in SI units (0 without a profile). */
function profileValue(run: DriveRuntime, time: number): number {
  return run.resolved === null ? 0 : run.resolved.profile.evaluate(time).value * run.resolved.scale;
}

/** Terminal voltage commanded by a voltage-mode drive at `time`. */
const commandedVolts = (run: DriveRuntime, time: number): number => (run.resolved === null ? run.constantVolts : profileValue(run, time));

/** Shaft torque a torque-mode drive commands at `time`, or the torque the loop holds (joint torque held, back through the gearhead). */
function wantedShaftTorque(input: StepInput): number {
  const { run, aux } = input;
  if (run.drive.mode === 'torque') return profileValue(run, input.time);
  const held = aux[run.base + AUX.heldTorque];
  return shaftTorqueFor(run.params, held === undefined ? 0 : held, input.omegaMotor, input.mesh);
}

const slot = (aux: Float64Array, run: DriveRuntime, offset: number): number => elementAt(aux, run.base + offset);

/** True when the closed loop's command sits at its torque limit (anti-windup flag of the current-driven kinds). */
function loopSaturated(input: StepInput): boolean {
  const { run, aux } = input;
  return run.loop !== null && Math.abs(slot(aux, run, AUX.heldTorque)) >= run.loop.torqueLimit * (1 - 1e-12);
}

type DcParams = Extract<DriveRuntime['machine'], { kind: 'dc' }>['params'];

/**
 * A step with thermal feedback (TR-DRV-09, spec 13.43 / 13.47): `advance` runs the kind's law with the winding resistance factor `1 + alpha (T - 25 C)` of
 * the start-of-step winding temperature (ambient + the rise kept in `aux`), then the heat of the step (`heatJ(outcome, factor)`, constant over the step) advances
 * the two-node network exactly. Without a thermal run the datasheet resistance is used unchanged (factor 1, nothing stored).
 */
function withThermal(
  input: StepInput,
  advance: (factor: number) => StepOutcome,
  heatJ: (outcome: StepOutcome, factor: number) => number,
): StepOutcome {
  const { run, aux, dt } = input;
  if (run.thermal === null) return advance(1);
  const { network, ambientC } = run.thermal;
  const rise: [number, number] = [slot(aux, run, AUX.windingRise), slot(aux, run, AUX.housingRise)];
  const factor = resistanceAt(network, ambientC + rise[0]) / network.r25;
  const outcome = advance(factor);
  const next = stepThermal(network, rise, heatJ(outcome, factor) / dt, dt);
  aux[run.base + AUX.windingRise] = next[0];
  aux[run.base + AUX.housingRise] = next[1];
  return outcome;
}

const copperOf = (outcome: StepOutcome): number => outcome.copperJ;

/** The dc step: the winding resistance of the step is R25 · factor; the copper loss heats the winding. */
function stepDc(input: StepInput, base: DcParams): StepOutcome {
  return withThermal(input, (factor) => stepDcAt(input, { ...base, resistanceOhm: base.resistanceOhm * factor }), copperOf);
}

function stepDcAt(input: StepInput, params: DcParams): StepOutcome {
  const { run, time, omegaMotor, aux, dt } = input;
  const ke = params.torqueConstant;
  let volts = 0;
  let limited = 0;
  let clipped = 0;
  let step;
  if (run.drive.mode === 'voltage') {
    volts = commandedVolts(run, time);
    const steady = (volts - ke * omegaMotor) / params.resistanceOhm;
    if (Math.abs(steady) > run.currentLimitA) {
      volts = ke * omegaMotor + params.resistanceOhm * Math.sign(steady) * run.currentLimitA;
      limited = 1;
    }
    step = electricalStep(params, volts, omegaMotor, slot(aux, run, AUX.current), dt);
  } else {
    const wanted = wantedShaftTorque(input) / ke;
    const upper = Math.min(run.currentLimitA, (run.busVoltageV - ke * omegaMotor) / params.resistanceOhm);
    const lower = Math.max(-run.currentLimitA, (-run.busVoltageV - ke * omegaMotor) / params.resistanceOhm);
    const current = Math.min(upper, Math.max(lower, wanted));
    clipped = current === wanted ? 0 : 1;
    limited = clipped === 0 && !loopSaturated(input) ? 0 : 1;
    volts = params.resistanceOhm * current + ke * omegaMotor;
    step = { current, meanCurrent: current, copperJ: params.resistanceOhm * current * current * dt, magneticJ: 0 };
  }
  return {
    volts,
    current: step.current,
    meanCurrent: step.meanCurrent,
    shaftTorque: ke * step.meanCurrent,
    powerW: volts * step.meanCurrent,
    copperJ: step.copperJ,
    magneticJ: step.magneticJ,
    extraJ: [],
    limited,
    clipped,
  };
}

/** The pmsm step: R(T) enters the dq voltage equations (v_d, v_q) and the copper loss 1.5 R (i_d² + i_q²); the field-weakening envelope keeps R = 0 (model form). */
function stepPmsm(input: StepInput, machine: Extract<DriveRuntime['machine'], { kind: 'pmsm' }>): StepOutcome {
  return withThermal(
    input,
    (factor) => stepPmsmAt(input, machine, { ...machine.params, resistanceOhm: machine.params.resistanceOhm * factor }),
    copperOf,
  );
}

function stepPmsmAt(input: StepInput, machine: Extract<DriveRuntime['machine'], { kind: 'pmsm' }>, params: PmsmParameters): StepOutcome {
  const point = pmsmOperatingPoint(params, machine.limits, wantedShaftTorque(input), input.omegaMotor);
  const clipped = point.clipped ? 1 : 0;
  return {
    volts: point.voltageV,
    current: point.currentA,
    meanCurrent: point.currentA,
    shaftTorque: point.torqueNm,
    powerW: point.powerW,
    copperJ: point.copperW * input.dt,
    magneticJ: 0,
    extraJ: [],
    limited: clipped === 0 && !loopSaturated(input) ? 0 : 1,
    clipped,
  };
}

/** Supply of an induction drive at `time`: phase voltage (V RMS) and frequency (Hz, signed). */
function inductionSupply(input: StepInput, machine: Extract<DriveRuntime['machine'], { kind: 'induction' }>): [number, number] {
  const { run, time } = input;
  if (run.drive.mode === 'frequency') {
    const frequency = profileValue(run, time);
    return [voltsPerHertz(machine.params, frequency), frequency];
  }
  return [commandedVolts(run, time), machine.frequencyHz === null ? Number.NaN : machine.frequencyHz];
}

/** The induction step: the stator and rotor resistance of the equivalent circuit are R25 · factor (one winding temperature); the winding heat is the network's own 3 (R1 + R2) I2² (the same as the post-run series and size_drive; the magnetising-current copper and the iron loss are booked in the ledger but do not heat the network). */
function stepInduction(input: StepInput, machine: Extract<DriveRuntime['machine'], { kind: 'induction' }>): StepOutcome {
  return withThermal(
    input,
    (factor) => stepInductionAt(input, machine, { ...machine.params, r1: machine.params.r1 * factor, r2: machine.params.r2 * factor }),
    (outcome, factor) => 3 * (machine.params.r1 + machine.params.r2) * factor * outcome.current * outcome.current * input.dt,
  );
}

function stepInductionAt(
  input: StepInput,
  machine: Extract<DriveRuntime['machine'], { kind: 'induction' }>,
  params: InductionParameters,
): StepOutcome {
  const [volts, frequency] = inductionSupply(input, machine);
  const point = inductionPoint(params, volts, frequency, input.omegaMotor);
  input.aux[input.run.base + AUX.frequency] = frequency;
  return {
    volts,
    current: point.currentA,
    meanCurrent: point.currentA,
    shaftTorque: point.torqueNm,
    powerW: point.powerW,
    copperJ: point.statorCopperW * input.dt,
    magneticJ: 0,
    extraJ: [point.ironW * input.dt, point.rotorCopperW * input.dt],
    limited: 0,
    clipped: 0,
  };
}

/** Quantise `angle` to a multiple of `increment`. */
const quantised = (angle: number, increment: number): number => Math.round(angle / increment) * increment;

/** The stepper step: the phase resistance is R25 · factor in the chopper voltage R·I, the copper loss 2 R I²; the chopper holds the current, so the roll-off (bus / L limited at speed) does not depend on R. */
function stepStepper(input: StepInput, machine: Extract<DriveRuntime['machine'], { kind: 'stepper' }>): StepOutcome {
  return withThermal(
    input,
    (factor) => stepStepperAt(input, machine, { ...machine.params, resistanceOhm: machine.params.resistanceOhm * factor }),
    copperOf,
  );
}

function stepStepperAt(
  input: StepInput,
  machine: Extract<DriveRuntime['machine'], { kind: 'stepper' }>,
  params: StepperParameters,
): StepOutcome {
  const { run, time, omegaMotor, thetaMotor, aux, dt } = input;
  const reference = profileValue(run, time);
  const first = slot(aux, run, AUX.steps) === 0;
  // position profile: the commanded motor angle; velocity profile: the integral of the commanded step rate (midpoint rule)
  const previous = slot(aux, run, AUX.command);
  const commanded = run.drive.mode === 'position' ? params.gearRatio * reference : previous + params.gearRatio * reference * dt;
  const increment = (2 * Math.PI) / (params.stepsPerRev * machine.division);
  if (first) aux[run.base + AUX.offset] = thetaMotor - quantised(commanded, increment);
  const field = slot(aux, run, AUX.offset) + quantised(commanded, increment);
  const scale = machine.setCurrentA / params.ratedCurrentA;
  const torque = stepperTorque(params, thetaMotor, field, omegaMotor, scale);
  const active = torque.fieldNm + torque.detentNm;
  const lost = 4 * periodsLost(torque.lagRad);
  aux[run.base + AUX.command] = commanded;
  aux[run.base + AUX.lag] = torque.lagRad;
  aux[run.base + AUX.lostSteps] = lost;
  if (lost !== 0 && slot(aux, run, AUX.lostTime) < 0) aux[run.base + AUX.lostTime] = time;
  const copperW = 2 * params.resistanceOhm * machine.setCurrentA * machine.setCurrentA;
  return {
    volts: params.resistanceOhm * machine.setCurrentA,
    current: machine.setCurrentA,
    meanCurrent: machine.setCurrentA,
    shaftTorque: active + torque.dampingNm,
    // the field's stored energy is not tracked: the electrical input is the copper loss plus the work of the energised field and the detent
    powerW: copperW + active * omegaMotor,
    copperJ: copperW * dt,
    magneticJ: 0,
    extraJ: [params.dampingNmsPerRad * omegaMotor * omegaMotor * dt],
    limited: 0,
    clipped: 0,
  };
}

/** The step of the motor of `input.run`, by its kind. */
export function stepMachine(input: StepInput): StepOutcome {
  const { machine } = input.run;
  switch (machine.kind) {
    case 'dc':
      return stepDc(input, machine.params);
    case 'pmsm':
      return stepPmsm(input, machine);
    case 'induction':
      return stepInduction(input, machine);
    case 'stepper':
      return stepStepper(input, machine);
  }
}
