/** What a run says about its datasheet motors (PHY-23 TR-DRV-20): peaks and finals per motor, tracking, the energy ledger and the drive warnings. */

import type { SimulationTrace } from '@core/dynamics/physicsEngine';
import type { Motor } from '@core/model/dynamics';
import type { DriveRuntime } from './actuators/block';
import { electricalTimeConstant, isQuasiStatic } from './actuators/dcMotor';
import { checkDatasheet } from './actuators/motorData';
import { isDatasheetMotor, motorCapacity, peakJointTorque, thermalOf } from './actuators/machine';
import { DEFAULT_MOTOR_AMBIENT_C, windingTemperatureSeries, type ThermalParams } from './actuators/thermal';
import { AUX } from './actuators/controller';
import { machineWarnings, stepperRunData, type StepperRunData } from './actuators/machineWarnings';
import { driveSeries, trackingOf, type DriveSeries, type Tracking } from './actuators/series';
import type { EnergyData } from './energyReport';
import { ledgerOf, type LedgerData } from './ledger';
import { appendAll } from '@lib/appendAll';

const last = (values: readonly number[]): number => values[values.length - 1] ?? 0;
const peak = (values: readonly number[]): number => values.reduce((largest, value) => Math.max(largest, Math.abs(value)), 0);
const rms = (values: readonly number[]): number =>
  Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / Math.max(1, values.length));

/** A tracking error above 1 % of the move (0.5 deg when the reference does not move) is not an inverse-dynamics effort (TR-DRV-11). */
const TRACKING_FRACTION = 0.01;
const TRACKING_FLOOR_RAD = (0.5 * Math.PI) / 180;

/** Largest tracking error that still reads as following the profile: 1 % of the move, 0.5 deg when the reference does not move. */
export const trackingLimit = (tracking: Tracking): number => (tracking.range > 0 ? TRACKING_FRACTION * tracking.range : TRACKING_FLOOR_RAD);

export interface DriveRunData {
  readonly joint: string;
  readonly mode: string;
  readonly profile: string | null;
  readonly gearRatio: number;
  readonly peak: {
    readonly currentA: number;
    readonly voltageV: number;
    readonly jointTorqueNm: number;
    readonly shaftSpeedRpm: number;
    readonly electricalPowerW: number;
  };
  readonly final: { readonly currentA: number; readonly voltageV: number; readonly jointTorqueNm: number; readonly shaftSpeedRpm: number };
  readonly rms: { readonly currentA: number; readonly jointTorqueNm: number };
  /** Samples where the current limit or the bus voltage clipped the command. */
  readonly limitedSamples: number;
  readonly tracking?: Tracking;
  /** Stepper only: steps lost, first loss time and peak electrical lag. */
  readonly stepper?: StepperRunData;
  /** True when the datasheet passed check_motor_data and carries no acceptInconsistent. */
  readonly verified: boolean;
  readonly sourceGrade: string;
  readonly series?: DriveSeries & { readonly windingC?: number[] };
  /** Datasheet limits the plot strip draws (with series): torque at the continuous / peak current on the joint, winding temperature limit. */
  readonly limits?: DriveLimits;
}

interface DriveLimits {
  readonly continuousTorqueNm?: number;
  readonly peakTorqueNm?: number;
  readonly windingMaxC?: number;
  /** Ambient temperature the winding series starts from, C. */
  readonly ambientC?: number;
}

export interface DriveReport {
  readonly drives: Record<string, DriveRunData>;
  readonly ledger: LedgerData | null;
  readonly warnings: string[];
}

/** Why the effort bound of a governor (speed / linear_speed motor) is not credible, or null: no source, or more than 10x the peak effort used by the run. */
export function unboundedEffort(motor: Motor, peakUsed: number | null): string | null {
  if (motor.kind !== 'speed' && motor.kind !== 'linear_speed') return null;
  const [bound, unit, noun] = motor.kind === 'speed' ? [motor.maxTorque, 'N·m', 'torque'] : [motor.maxForceN, 'N', 'force'];
  const label = motor.kind === 'speed' ? 'speed motor' : 'linear speed motor';
  if (motor.source === undefined)
    return `DRV_EFFORT_UNBOUNDED: ${label} '${motor.id}' limits its ${noun} to ${bound} ${unit} with no motor model and no source; use add_motor kind "dc" or give a sourced limit`;
  if (peakUsed !== null && peakUsed > 0 && bound > 10 * peakUsed)
    return `DRV_EFFORT_UNBOUNDED: ${label} '${motor.id}' bound ${bound} ${unit} is more than 10x the peak effort used (${peakUsed.toPrecision(3)} ${unit})`;
  return null;
}

/** Winding temperature series: the run's own state (ambient + the rise kept in `aux`) with thermal feedback, else the post-run network on the sampled current. */
function windingOf(run: DriveRuntime, series: DriveSeries, ambientC: number, network: ThermalParams, trace: SimulationTrace): number[] {
  const rise = run.thermal === null ? undefined : trace.aux?.[run.base + AUX.windingRise];
  return rise === undefined
    ? windingTemperatureSeries(network, series.times, series.currentA, ambientC).windingC
    : rise.map((value) => ambientC + value);
}

/** `series` with the winding temperature (thermal network at `ambientC`, motors with thermal data) and the datasheet limits of the motor. */
function seriesBlock(
  run: DriveRuntime,
  series: DriveSeries,
  ambientC: number,
  trace: SimulationTrace,
): { series: DriveSeries & { windingC?: number[] }; limits: DriveLimits } {
  const motor = run.motor;
  if (!isDatasheetMotor(motor)) return { series, limits: {} };
  const network = thermalOf(motor);
  const capacity = motorCapacity(motor);
  const continuous = capacity.continuousCurrentA?.value;
  return {
    series: network === null ? series : { ...series, windingC: windingOf(run, series, ambientC, network, trace) },
    limits: {
      peakTorqueNm: peakJointTorque(motor),
      ...(continuous === undefined ? {} : { continuousTorqueNm: peakJointTorque(motor, continuous) }),
      ...(network === null ? {} : { windingMaxC: network.maxWindingC, ambientC }),
    },
  };
}

export function driveReport(
  runs: readonly DriveRuntime[],
  layout: Parameters<typeof ledgerOf>[0],
  trace: SimulationTrace,
  energy: EnergyData | undefined,
  timestep: number,
  withSeries: boolean,
  ambientC: number = DEFAULT_MOTOR_AMBIENT_C,
): DriveReport {
  const warnings: string[] = [];
  const drives: Record<string, DriveRunData> = {};
  for (const run of runs) {
    const series = driveSeries(run, trace);
    const tracking = trackingOf(run, trace);
    const stepper = stepperRunData(run, trace);
    const check = checkDatasheet(run.motor);
    const unverified = !check.consistent || run.motor.acceptInconsistent !== undefined;
    drives[run.motor.id] = {
      joint: run.motor.joint,
      mode: run.drive.mode,
      profile: run.drive.profile ?? null,
      gearRatio: run.params.gearRatio,
      peak: {
        currentA: peak(series.currentA),
        voltageV: peak(series.voltageV),
        jointTorqueNm: peak(series.jointTorqueNm),
        shaftSpeedRpm: peak(series.shaftSpeedRpm),
        electricalPowerW: peak(series.electricalPowerW),
      },
      final: {
        currentA: last(series.currentA),
        voltageV: last(series.voltageV),
        jointTorqueNm: last(series.jointTorqueNm),
        shaftSpeedRpm: last(series.shaftSpeedRpm),
      },
      rms: { currentA: rms(series.currentA), jointTorqueNm: rms(series.jointTorqueNm) },
      limitedSamples: series.limited.filter((flag) => flag > 0).length,
      ...(tracking === null ? {} : { tracking }),
      ...(stepper === null ? {} : { stepper }),
      verified: !unverified,
      sourceGrade: run.motor.source.grade,
      ...(withSeries ? seriesBlock(run, series, ambientC, trace) : {}),
    };
    if (unverified)
      warnings.push(
        `motor '${run.motor.id}': datasheet checks failed and were accepted (${run.motor.acceptInconsistent ?? 'no reason'}); results are unverified`,
      );
    if (run.machine.kind === 'dc' && run.machine.params.inductanceH > 0 && isQuasiStatic(run.machine.params, timestep))
      warnings.push(
        `DRV_ELECTRICAL_QUASI_STATIC: motor '${run.motor.id}' electrical time constant ${(electricalTimeConstant(run.machine.params) * 1e6).toPrecision(3)} us is below timestep/50 (${timestep} s): the current is treated as quasi-static`,
      );
    appendAll(warnings, machineWarnings(run, trace, peak(series.voltageV), timestep));
    if (tracking !== null && run.drive.mode === 'prescribed') {
      const threshold = trackingLimit(tracking);
      if (tracking.peakError > threshold)
        warnings.push(
          `DRV_TRACKING_ERROR: prescribed drive of '${run.motor.id}' lagged its profile by up to ${tracking.peakError.toPrecision(3)} ${tracking.unit} (limit ${threshold.toPrecision(3)}): the effort is not the inverse dynamics (raise effortLimit or the current limit)`,
        );
    }
  }
  return { drives, ledger: ledgerOf(layout, trace, energy, withSeries), warnings };
}
