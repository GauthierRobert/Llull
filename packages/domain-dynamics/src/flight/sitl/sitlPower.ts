/**
 * Battery sag of a SITL session: the powertrains of the document (add_battery + add_flight_powertrain) run alongside the lock-step physics with
 * the flight block's own pack, motor and ESC laws (`powerBlock`): each substep the rotors' shaft torque gives the bus current, the pack's
 * terminal voltage falls with the current and the state of charge, and the motor speed the pack still sustains caps the rotor speed.
 */

import { elementAt } from '@lib/elementAt';
import type { PowerRuntime } from '../powerBlock';
import { compilePower, initialPowerAux, packRpm, POWER, POWER_SLOTS, stepPower } from '../powerBlock';
import type { FlightBattery, FlightPowertrain } from '../powerModel';

/** A powertrain with the servo outputs (indexes into the vehicle's rotors) it feeds. */
export interface SitlPowerFeed {
  readonly runtime: PowerRuntime;
  readonly servoIndexes: readonly number[];
}

/** The feeds of the powertrains that drive at least one of the vehicle's rotors (`rotorIds` in servo order). */
export function compileFeeds(
  powertrains: readonly FlightPowertrain[],
  batteries: Readonly<Record<string, FlightBattery>>,
  rotorIds: readonly string[],
): SitlPowerFeed[] | { readonly error: string } {
  const feeds: SitlPowerFeed[] = [];
  for (const powertrain of powertrains) {
    const battery = Object.hasOwn(batteries, powertrain.batteryId) ? batteries[powertrain.batteryId] : undefined;
    if (battery === undefined) return { error: `powertrain '${powertrain.id}' names a missing battery '${powertrain.batteryId}'` };
    const servoIndexes = powertrain.rotorIds.map((id) => rotorIds.indexOf(id)).filter((index) => index >= 0);
    if (servoIndexes.length > 0) feeds.push({ runtime: compilePower(powertrain, battery, rotorIds), servoIndexes });
  }
  return feeds;
}

/** Torque (N·m) a rotor needs at servo output `index` turning at `rpm`. */
type TorqueOf = (index: number, rpm: number) => number;

/** Battery state as ArduPilot's JSON backend reads it (Volts, Amps). */
interface BatteryReading {
  readonly voltageV: number;
  readonly currentA: number;
}

export interface SitlPower {
  /** Rotor speeds (rev/min) the packs let the motors reach for the speeds `rpm` asked; unfed rotors keep theirs. */
  limit(rpm: readonly number[], torqueOf: TorqueOf): number[];
  /** Advance the packs by `dt` s at time `time` with the rotors at `rpm`. */
  step(rpm: readonly number[], torqueOf: TorqueOf, time: number, dt: number): void;
  /** Lowest terminal voltage and total current over the packs; null without a powertrain. */
  reading(): BatteryReading | null;
  /** Back to the full initial state of charge. */
  reset(): void;
}

export function createSitlPower(feeds: readonly SitlPowerFeed[]): SitlPower {
  const aux = new Float64Array(feeds.length * POWER_SLOTS);
  const reset = (): void => {
    aux.fill(0);
    feeds.forEach((feed, k) => initialPowerAux(feed.runtime, aux, k * POWER_SLOTS));
  };
  reset();
  return {
    limit(rpm, torqueOf) {
      const out = [...rpm];
      feeds.forEach((feed, k) => {
        for (const i of feed.servoIndexes)
          out[i] = packRpm(feed.runtime, aux, k * POWER_SLOTS, elementAt(rpm, i), torqueOf(i, elementAt(rpm, i)));
      });
      return out;
    },
    step(rpm, torqueOf, time, dt) {
      feeds.forEach((feed, k) => {
        const loads = feed.servoIndexes.map((i) => ({ torqueNm: torqueOf(i, elementAt(rpm, i)), rpm: elementAt(rpm, i) }));
        stepPower(feed.runtime, aux, k * POWER_SLOTS, loads, time, dt);
      });
    },
    reading() {
      if (feeds.length === 0) return null;
      let voltageV = Infinity;
      let currentA = 0;
      feeds.forEach((_, k) => {
        voltageV = Math.min(voltageV, aux[k * POWER_SLOTS + POWER.voltage] ?? 0);
        currentA += aux[k * POWER_SLOTS + POWER.current] ?? 0;
      });
      return { voltageV, currentA };
    },
    reset,
  };
}
