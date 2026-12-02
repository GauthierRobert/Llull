/** Tool-contact rule of fe_springback_report (PHY-16 §5.2): the release of a punch stroke removes the contact pairs of the driven tool. */

import type { AnalysisCase } from '@core/model/analysis';
import type { ContactPair } from '@core/model/contact';

interface PairRef {
  readonly id: string;
  readonly name: string;
  readonly slave: string;
  readonly master: string;
}

export interface ToolContact {
  /** Pairs active in the form step and switched off (`*MODEL CHANGE, TYPE=CONTACT PAIR, REMOVE`) by the release step. */
  readonly removed: readonly PairRef[];
  /** Pairs active in the form step and still active in the release step (the strip is then supported by them). */
  readonly kept: readonly PairRef[];
  /** Message when a pair of a driven part is still active in the release step, else null. */
  readonly problem: string | null;
}

const ref = (pair: ContactPair): PairRef => ({ id: pair.id, name: pair.name, slave: pair.slave.entityId, master: pair.master.entityId });

const activeIn = (pair: ContactPair, stepId: string): boolean => pair.activeSteps === undefined || pair.activeSteps.includes(stepId);

/**
 * Contact of the form -> release transition: a driven part is the target of a displacement / rotation step up to the form step (the punch of a stroke,
 * the end face of a rotation); a pair of a driven part still active in the release step is a problem (the tool would still push on or hold the strip).
 * @invariant a case without contact pairs gives empty lists and no problem
 */
export function toolContact(analysis: AnalysisCase, formStep: string, releaseStep: string): ToolContact {
  const nonlinear = analysis.nonlinear;
  const pairs = (analysis.contact?.pairOrder ?? []).flatMap((id) => {
    const pair = analysis.contact?.pairs[id];
    return pair === undefined ? [] : [pair];
  });
  const upToForm = nonlinear === undefined ? [] : nonlinear.stepOrder.slice(0, nonlinear.stepOrder.indexOf(formStep) + 1);
  const driven = new Set(
    upToForm.flatMap((id) => {
      const control = nonlinear?.steps[id]?.control;
      return control?.kind === 'displacement' || control?.kind === 'rotation' ? [control.target.entityId] : [];
    }),
  );
  const formed = pairs.filter((pair) => activeIn(pair, formStep));
  const removed = formed.filter((pair) => !activeIn(pair, releaseStep)).map(ref);
  const kept = formed.filter((pair) => activeIn(pair, releaseStep));
  const stuck = kept.find((pair) => driven.has(pair.slave.entityId) || driven.has(pair.master.entityId));
  return {
    removed,
    kept: kept.map(ref),
    problem:
      stuck === undefined
        ? null
        : `contact pair '${stuck.id}' (${stuck.name}) of a driven part is still active in releaseStep '${releaseStep}': remove it there (update_contact_pair activeSteps without '${releaseStep}', *MODEL CHANGE REMOVE), otherwise the tool still acts on the strip`,
  };
}
