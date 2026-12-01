/** The reaction and end-stop series of a run: reads at the chunk ends, the series at the samples, the peaks between them. */

import type { SimulationTrace, StepPeak } from '@core/dynamics/physicsEngine';
import type { ContactSolution } from './contacts';
import { type Controls, type Environment, accelerations } from './dynamics';
import { type Reactions, reactionsOf } from './reactions';
import type { V3 } from './linalg';
import { elementAt } from '@lib/elementAt';

const norm = (v: V3): number => Math.hypot(v[0], v[1], v[2]);

export interface ReactionTrace {
  /** Reactions of the state (q, qd) at t, tracked for the peaks; null when the run does not record them. */
  read(t: number, q: readonly number[], qd: readonly number[], controls: Controls): Reactions | null;
  /** Appends a read to the sampled series. */
  push(read: Reactions | null): void;
  /** Keeps the largest penetration and force of the end stops seen at an accepted state. */
  stops(contact: ContactSolution): void;
  result(energy: boolean): Pick<SimulationTrace, 'jointReaction' | 'reactionPeaks' | 'loopForce' | 'stops'>;
}

export function createReactionTrace(env: Environment, wanted: boolean): ReactionTrace {
  const loopForce: Record<string, V3[]> = Object.fromEntries(env.loops.map((loop) => [loop.id, []]));
  const jointReaction: Record<string, { force: V3[]; moment: V3[] }> = Object.fromEntries(
    env.tree.coordinates.filter((c) => !c.virtual).map((c) => [c.jointId, { force: [], moment: [] }]),
  );
  const peaks: Record<string, { force: StepPeak; moment: StepPeak | null }> = {};
  const stopPeaks: Record<string, { peakPenetration: number; peakForce: number }> = {};
  // the two edges of a backlash share one result key, hence one peak record
  const peakOfStop = env.stops.map((stop) => (stopPeaks[stop.joint] ??= { peakPenetration: 0, peakForce: 0 }));
  const keep = (id: string, force: V3, moment: V3 | null, timeS: number): void => {
    const [f, m] = [norm(force), moment === null ? 0 : norm(moment)];
    const held = peaks[id];
    peaks[id] = {
      force: held === undefined || f > held.force.value ? { value: f, timeS } : held.force,
      moment: moment === null ? null : held?.moment == null || m > held.moment.value ? { value: m, timeS } : held.moment,
    };
  };
  return {
    read(t, q, qd, controls) {
      if (!wanted) return null;
      const reactions = reactionsOf(env, q, qd, accelerations(env, t, q, qd, controls));
      env.loops.forEach((loop, i) => keep(loop.id, reactions.loops[i] ?? [0, 0, 0], null, t));
      env.tree.coordinates.forEach((c, i) => {
        if (!c.virtual) keep(c.jointId, reactions.joints[i]?.force ?? [0, 0, 0], reactions.joints[i]?.moment ?? [0, 0, 0], t);
      });
      return reactions;
    },
    push(read) {
      if (read === null) return;
      env.loops.forEach((loop, i) => loopForce[loop.id]?.push(read.loops[i] ?? [0, 0, 0]));
      env.tree.coordinates.forEach((c, i) => {
        jointReaction[c.jointId]?.force.push(read.joints[i]?.force ?? [0, 0, 0]);
        jointReaction[c.jointId]?.moment.push(read.joints[i]?.moment ?? [0, 0, 0]);
      });
    },
    stops(contact) {
      peakOfStop.forEach((peak, i) => {
        peak.peakPenetration = Math.max(peak.peakPenetration, elementAt(contact.stopDepth, i));
        peak.peakForce = Math.max(peak.peakForce, elementAt(contact.stopForce, i));
      });
    },
    result(energy) {
      return {
        ...(wanted ? { jointReaction, reactionPeaks: peaks, ...(env.loops.length > 0 ? { loopForce } : {}) } : {}),
        ...(energy && env.stops.length > 0 ? { stops: stopPeaks } : {}),
      };
    },
  };
}
