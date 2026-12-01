/**
 * Energy books of the reference engine (DRV 13.49): the quantities the port reports for the plugin's ledger, accumulated as extra ODE components.
 * Each accumulator is the time integral of a power evaluated from the same solved state as the accelerations, carried by the Dormand-Prince step with
 * the stage weights of the state itself (5th order) and kept out of the step-size control, so the trajectory is bit-identical with or without books.
 * - appliedWork  = ∫ Σ (loads + held actuator forces + servos on the joints) · q̇ dt          (MuJoCo: qfrc_applied + servo actuators)
 * - actuatorWork = ∫ Σ (held actuator forces) · q̇ dt
 * - friction:<joint>       = ∫ (state-dependent level above the constant friction) · |q̇| dt, while slipping
 * - transmission:<id>      = ∫ (loss level of the transmission) · |q̇ input| dt, while slipping
 * - stop:<joint> / backlash:<id> = ∫ λ · ḋ dt − ½ K d² (work of the stop row minus the spring energy it still holds: what the stop has absorbed)
 * The constant friction and the damping heat stay with the plugin (it integrates them from the sampled speeds, for every engine).
 */

import type { SimulationModel, SimulationTrace } from '@core/dynamics/physicsEngine';
import { elementAt } from '@lib/elementAt';
import type { Environment, Evaluation } from './dynamics';
import { at } from './linalg';

type HeatLayout = NonNullable<SimulationTrace['heat']>['layout'];

/** Accumulators 0 and 1 are the applied and the actuator work; the heat entries follow. */
const HEAT_OFFSET = 2;

export interface EnergyBooks {
  /** Number of accumulators (the trailing components of the integrated state). */
  readonly size: number;
  /** Heat entries of the model (the port's `SimulationTrace.heat.layout`); null when the model has no joint physics, lossy transmission or backlash. */
  readonly layout: HeatLayout | null;
  /** Friction level (N·m or N) above the constant one of each axis of `env.frictions` for the running step, set by the engine before it integrates. */
  readonly dynamicLevel: Float64Array;
  /** Loss level of each lossy transmission of `env.losses` for the running step. */
  readonly lossLevel: Float64Array;
  /** Time derivative of the accumulators at the solved state; `qd` is the joint velocity. */
  power(evaluation: Evaluation, qd: readonly number[], actuatorForce: readonly number[]): number[];
  /** Cumulative values of the port's heat entries at the accumulators `acc` and joint coordinates `q` (the spring energy of the stops is taken off). */
  heat(acc: readonly number[], q: ArrayLike<number>): number[];
}

const dot = (row: readonly number[], v: ArrayLike<number>): number => row.reduce((sum, value, k) => sum + value * at(v, k), 0);

export function createEnergyBooks(env: Environment): EnergyBooks {
  const model: SimulationModel = env.model;
  const physics = model.jointPhysics;
  const lossy = env.losses.map((loss) => `transmission:${loss.id}`);
  const frictionJoints = physics?.frictionJoints ?? [];
  const limits = (physics?.limits ?? []).map((limit) => `stop:${limit.joint}`);
  const backlash = model.transmissions.flatMap((coupling) => (coupling.backlash === undefined ? [] : [`backlash:${coupling.id}`]));
  const entries = [...lossy, ...frictionJoints.map((joint) => `friction:${joint}`), ...limits, ...backlash];
  const index = (entry: string): number => entries.indexOf(entry);
  const hasBlock = physics !== undefined || lossy.length > 0 || backlash.length > 0;
  const layout: HeatLayout = [
    ...lossy.map((_, k) => ({ element: elementAt(lossy, k), kind: 'transmission_loss' as const })),
    ...frictionJoints.map((joint) => ({ element: `friction:${joint}`, kind: 'friction' as const })),
    ...[...limits, ...backlash].map((element) => ({ element, kind: 'stop' as const })),
  ];
  const frictionEntry = env.frictions.map((axis) => (axis.dynamicIndex < 0 ? -1 : index(`friction:${axis.joint}`)));
  const lossEntry = env.losses.map((_, k) => index(elementAt(lossy, k)));
  const stopEntry = env.stops.map((stop) => (stop.book === undefined ? -1 : index(stop.book.entry)));
  const dynamicLevel = new Float64Array(env.frictions.length);
  const lossLevel = new Float64Array(env.losses.length);
  const size = HEAT_OFFSET + entries.length;
  return {
    size,
    layout: hasBlock ? layout : null,
    dynamicLevel,
    lossLevel,
    power(evaluation, qd, actuatorForce) {
      const rate = new Array<number>(size).fill(0);
      let applied = 0;
      let actuator = 0;
      evaluation.drive.forEach((force, i) => {
        applied += force * at(qd, i);
        actuator += at(actuatorForce, i) * at(qd, i);
      });
      rate[0] = applied;
      rate[1] = actuator;
      const contact = evaluation.contact;
      if (contact === null) return rate;
      env.frictions.forEach((axis, i) => {
        if (contact.mode.friction[i] === 0) return;
        const speed = Math.abs(at(qd, axis.coordinate));
        const own = frictionEntry[i] ?? -1;
        if (own >= 0) rate[HEAT_OFFSET + own] = at(rate, HEAT_OFFSET + own) + at(dynamicLevel, i) * speed;
        for (const k of axis.losses) {
          const target = HEAT_OFFSET + (lossEntry[k] ?? -1);
          if (target >= HEAT_OFFSET) rate[target] = at(rate, target) + at(lossLevel, k) * speed;
        }
      });
      env.stops.forEach((stop, i) => {
        const target = HEAT_OFFSET + (stopEntry[i] ?? -1);
        if (target >= HEAT_OFFSET) rate[target] = at(rate, target) + (contact.stopForce[i] ?? 0) * dot(stop.row, qd);
      });
      return rate;
    },
    heat(acc, q) {
      const values = entries.map((_, k) => at(acc, HEAT_OFFSET + k));
      env.stops.forEach((stop, i) => {
        const target = stopEntry[i] ?? -1;
        if (target < 0 || stop.book === undefined) return;
        const depth = Math.max(0, dot(stop.row, q) - stop.limit);
        values[target] = at(values, target) - 0.5 * stop.book.stiffness * depth * depth;
      });
      return values;
    },
  };
}
