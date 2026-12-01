/** What a run says about its hydraulic cylinders (PHY-23 DRV-V1): peaks, finals, the chamber energy books, the warnings and, on request, the per-sample series. */

import type { ActuatorBlock, SimulationTrace } from '@core/dynamics/physicsEngine';
import { appendAll } from '@lib/appendAll';
import { maxOf } from '@lib/arrayExtrema';
import { HYD_AUX, type HydraulicRuntime } from './block';

interface HydraulicSeries {
  readonly times: number[];
  /** Gauge pressure of the driven chamber, Pa. */
  readonly pressurePa: number[];
  /** Flow into the driven chamber, m³/s (negative = back to the supply). */
  readonly flowM3s: number[];
  /** Force of the oil on the piston along the extension direction, N (negative = retracting). */
  readonly forceN: number[];
  /** Rod speed along the extension direction, m/s. */
  readonly speedMS: number[];
  readonly extensionM: number[];
  readonly opening: number[];
  readonly chamberVolumeM3: number[];
  /** Void volume left by cavitation, m³. */
  readonly voidM3: number[];
  /** Power drawn from the supply, W (negative = returned to it). */
  readonly supplyPowerW: number[];
  readonly orificeLossPowerW: number[];
  /** Flow lost through the leakage path, m³/s (>= 0). */
  readonly leakageFlowM3s: number[];
  /** Flow through the relief valve, m³/s (>= 0). */
  readonly reliefFlowM3s: number[];
  /** Flow into the chamber through the piston seal, m³/s (negative = out); only with `pistonSealLeakageLpmPerMPa` > 0. */
  readonly sealFlowM3s?: number[];
  /** Pressure of the feeding chamber, Pa; only with `inletCompressibility`. */
  readonly inletPressurePa?: number[];
  /** Flow into the feeding chamber from the supply, m³/s (negative = back to the supply); only with `inletCompressibility`. */
  readonly inletFlowM3s?: number[];
  /** Force times rod speed, W. */
  readonly outputPowerW: number[];
}

export interface HydraulicRunData {
  readonly joint: string;
  readonly direction: 'extend' | 'retract';
  /** Where the valve sits; for 'meter_out' the pressure, flow and void rows are those of the outlet chamber (the one discharging to tank through the valve); for 'regenerative' they are those of the joined cap + annulus chamber. */
  readonly circuit: 'meter_in' | 'meter_out' | 'regenerative';
  readonly supplyPressurePa: number;
  readonly valve: string;
  /** Chamber natural frequency at the dead volume on the carried mass, Hz. */
  readonly chamberNaturalFrequencyHz: number;
  readonly peak: {
    readonly pressurePa: number;
    readonly flowM3s: number;
    readonly forceN: number;
    readonly speedMS: number;
    readonly supplyPowerW: number;
  };
  readonly final: {
    readonly pressurePa: number;
    readonly flowM3s: number;
    readonly forceN: number;
    readonly speedMS: number;
    readonly extensionM: number;
  };
  /** J over the run: supply energy, throttling loss (orifice + leakage), energy stored by compressing the oil, and what is left for the piston (supply - loss - compression). */
  readonly energy: {
    readonly supplyJ: number;
    readonly orificeLossJ: number;
    readonly compressionJ: number;
    readonly pistonWorkJ: number;
    /** Part of `orificeLossJ` dissipated by the leakage C_leak p² (0 without leakage). */
    readonly leakageLossJ: number;
    /** Part of `orificeLossJ` dissipated by the relief valve (0 without one). */
    readonly reliefLossJ: number;
    /** Piston-seal loss, booked with the orifice loss in the ledger: G (p - p_other)² over the run; only present when the cylinder has `pistonSealLeakageLpmPerMPa` > 0. */
    readonly sealLossJ?: number;
    /** Part of `orificeLossJ`: the pump's surplus flow over its relief, only present when the cylinder has `pumpFlowLimitLpm`. */
    readonly pumpReliefLossJ?: number;
  } | null;
  /** The feeding chamber of a meter_out cylinder with `inletCompressibility` (the pressure / flow / void rows above stay those of the outlet chamber); absent otherwise. */
  readonly inlet?: {
    readonly peakPressurePa: number;
    readonly finalPressurePa: number;
    readonly peakFlowM3s: number;
    /** Largest void left by cavitation of the feeding chamber, m³. */
    readonly peakVoidM3: number;
  };
  /** Steps in which a chamber cavitated (either chamber with `inletCompressibility`). */
  readonly cavitatedSteps: number;
  /** Largest void volume left by cavitation over the samples, m³. */
  readonly peakVoidM3: number;
  /** m beyond the stroke ends the rod travelled (0 inside the stroke). */
  readonly strokeOvertravelM: number;
  readonly series?: HydraulicSeries;
}

export interface HydraulicReport {
  readonly cylinders: Record<string, HydraulicRunData>;
  readonly warnings: string[];
}

const last = (values: readonly number[]): number => values[values.length - 1] ?? 0;
const peak = (values: readonly number[]): number => values.reduce((largest, value) => Math.max(largest, Math.abs(value)), 0);

function seriesOf(run: HydraulicRuntime, trace: SimulationTrace): HydraulicSeries {
  const slot = (offset: number): number[] => trace.aux?.[run.base + offset] ?? [];
  const [force, speed] = [slot(HYD_AUX.force), slot(HYD_AUX.speed)];
  return {
    times: trace.times,
    pressurePa: slot(HYD_AUX.pressure),
    flowM3s: slot(HYD_AUX.flow),
    forceN: force,
    speedMS: speed,
    extensionM: slot(HYD_AUX.extension),
    opening: slot(HYD_AUX.opening),
    chamberVolumeM3: slot(HYD_AUX.volume),
    voidM3: slot(HYD_AUX.void),
    supplyPowerW: slot(HYD_AUX.supplyPower),
    orificeLossPowerW: slot(HYD_AUX.lossPower),
    leakageFlowM3s: slot(HYD_AUX.leakFlow),
    reliefFlowM3s: slot(HYD_AUX.reliefFlow),
    ...(run.sealM3sPerPa > 0 ? { sealFlowM3s: slot(HYD_AUX.sealFlow) } : {}),
    ...(run.inletCoefficient === null ? {} : { inletPressurePa: slot(HYD_AUX.inletPressure), inletFlowM3s: slot(HYD_AUX.inletFlow) }),
    outputPowerW: force.map((value, i) => value * (speed[i] ?? 0)),
  };
}

function energyOf(run: HydraulicRuntime, layout: ActuatorBlock['ledgerLayout'], trace: SimulationTrace): HydraulicRunData['energy'] {
  const total = (kind: 'hydraulic_input' | 'orifice_loss' | 'fluid_compression'): number | null => {
    const index = layout.findIndex((entry) => entry.element === run.cylinder.id && entry.kind === kind);
    const recorded = index < 0 ? undefined : trace.ledger?.[index];
    return recorded === undefined ? null : last(recorded);
  };
  const [supplyJ, orificeLossJ, compressionJ] = [total('hydraulic_input'), total('orifice_loss'), total('fluid_compression')];
  const [leakageLossJ, reliefLossJ, sealLossJ, pumpReliefLossJ] = [
    HYD_AUX.leakageLossJ,
    HYD_AUX.reliefLossJ,
    HYD_AUX.sealLossJ,
    HYD_AUX.pumpReliefLossJ,
  ].map((offset) => trace.aux?.[run.base + offset]);
  return supplyJ === null || orificeLossJ === null || compressionJ === null || leakageLossJ === undefined || reliefLossJ === undefined
    ? null
    : {
        supplyJ,
        orificeLossJ,
        compressionJ,
        pistonWorkJ: supplyJ - orificeLossJ - compressionJ,
        leakageLossJ: last(leakageLossJ),
        reliefLossJ: last(reliefLossJ),
        ...(run.sealM3sPerPa > 0 && sealLossJ !== undefined ? { sealLossJ: last(sealLossJ) } : {}),
        ...(run.pumpMaxM3s !== null && pumpReliefLossJ !== undefined ? { pumpReliefLossJ: last(pumpReliefLossJ) } : {}),
      };
}

/** Which chamber(s) of the cylinder opened a void. */
function cavitatedChamber(data: HydraulicRunData): string {
  if (data.inlet === undefined) return 'the chamber';
  const [inlet, outlet] = [data.inlet.peakVoidM3 > 0, data.peakVoidM3 > 0];
  return inlet && outlet ? 'both chambers' : inlet ? 'the feeding chamber' : 'the outlet chamber';
}

function warningsOf(run: HydraulicRuntime, data: HydraulicRunData): string[] {
  const id = run.cylinder.id;
  const warnings: string[] = [];
  if (data.cavitatedSteps > 0)
    warnings.push(
      `HYD_CAVITATION: ${cavitatedChamber(data)} of '${id}' fell to tank pressure in ${data.cavitatedSteps} step(s): the load pulls the piston faster than the valve feeds it (the oil column cannot pull); the pressure was held at 0 gauge while a void of up to ${(Math.max(data.peakVoidM3, data.inlet?.peakVoidM3 ?? 0) * 1e6).toPrecision(3)} cm³ refilled through the valve. Slow the load, open the valve, or add a counterbalance / make-up path: the motion while the void is open is not physical`,
    );
  if (data.strokeOvertravelM > 1e-9)
    warnings.push(
      `HYD_STROKE_EXCEEDED: the rod of '${id}' travelled ${(data.strokeOvertravelM * 1000).toPrecision(4)} mm beyond its ${run.cylinder.strokeMm} mm stroke: add end stops via set_joint_physics at the stroke ends; the chamber volume was held at the end value, so the energy ledger is not valid after the overtravel`,
    );
  if (data.peak.pressurePa > 1.01 * run.cylinder.supplyPressurePa)
    warnings.push(
      `HYD_OVERPRESSURE: the chamber of '${id}' reached ${(data.peak.pressurePa / 1e6).toPrecision(4)} MPa, above the supply ${(run.cylinder.supplyPressurePa / 1e6).toPrecision(4)} MPa: ${run.cylinder.circuit === 'meter_out' ? 'the outlet chamber is intensified by the area ratio and by an overrunning load' : 'an overrunning load drives oil back through the valve'}${run.relief === null ? ' (no relief valve is modelled: add reliefValve to limit it)' : ` (the relief valve cracks at ${(run.relief.crackingPa / 1e6).toPrecision(4)} MPa: raise its slope or lower the cracking pressure)`}`,
    );
  if (data.inlet !== undefined && data.inlet.peakPressurePa > 1.01 * run.cylinder.supplyPressurePa)
    warnings.push(
      `HYD_OVERPRESSURE: the feeding chamber of '${id}' reached ${(data.inlet.peakPressurePa / 1e6).toPrecision(4)} MPa, above the supply ${(run.cylinder.supplyPressurePa / 1e6).toPrecision(4)} MPa: the load pushes the piston back against the inlet (no feeding-side relief valve is modelled; reliefValve belongs to the outlet): lower the load or the supply imbalance, or add a supplyCheckValve to hold it`,
    );
  if (run.cylinder.source === undefined || run.cylinder.source.grade === 'C')
    warnings.push(
      `HYD_PARAM_UNSOURCED: the oil and orifice numbers of '${id}' carry ${run.cylinder.source === undefined ? 'no source' : 'a grade C source'}: results are plausible, not verified`,
    );
  return warnings;
}

export function hydraulicReport(
  runs: readonly HydraulicRuntime[],
  layout: ActuatorBlock['ledgerLayout'],
  trace: SimulationTrace,
  withSeries: boolean,
): HydraulicReport {
  const cylinders: Record<string, HydraulicRunData> = {};
  const warnings: string[] = [];
  for (const run of runs) {
    const series = seriesOf(run, trace);
    const slot = (offset: number): number[] => trace.aux?.[run.base + offset] ?? [];
    const cavitated = last(trace.aux?.[run.base + HYD_AUX.cavitated] ?? []);
    const overtravel = maxOf([0, ...series.extensionM.map((x) => Math.max(0, x - run.strokeM, -x))]);
    const data: HydraulicRunData = {
      joint: run.cylinder.joint,
      direction: run.cylinder.direction,
      circuit: run.cylinder.circuit === undefined ? 'meter_in' : run.cylinder.circuit,
      supplyPressurePa: run.cylinder.supplyPressurePa,
      valve: 'profile' in run.cylinder.valve ? `profile ${run.cylinder.valve.profile}` : `opening ${run.cylinder.valve.opening}`,
      chamberNaturalFrequencyHz: run.omega / (2 * Math.PI),
      peak: {
        pressurePa: last(slot(HYD_AUX.maxPressure)),
        flowM3s: peak(series.flowM3s),
        forceN: peak(series.forceN),
        speedMS: peak(series.speedMS),
        supplyPowerW: peak(series.supplyPowerW),
      },
      final: {
        pressurePa: last(series.pressurePa),
        flowM3s: last(series.flowM3s),
        forceN: last(series.forceN),
        speedMS: last(series.speedMS),
        extensionM: last(series.extensionM),
      },
      energy: energyOf(run, layout, trace),
      ...(run.inletCoefficient === null
        ? {}
        : {
            inlet: {
              peakPressurePa: last(slot(HYD_AUX.inletMaxPressure)),
              finalPressurePa: last(slot(HYD_AUX.inletPressure)),
              peakFlowM3s: peak(slot(HYD_AUX.inletFlow)),
              peakVoidM3: maxOf([0, ...slot(HYD_AUX.inletVoid)]),
            },
          }),
      cavitatedSteps: cavitated,
      peakVoidM3: maxOf([0, ...slot(HYD_AUX.void)]),
      strokeOvertravelM: overtravel,
      ...(withSeries ? { series } : {}),
    };
    cylinders[run.cylinder.id] = data;
    appendAll(warnings, warningsOf(run, data));
  }
  return { cylinders, warnings };
}
