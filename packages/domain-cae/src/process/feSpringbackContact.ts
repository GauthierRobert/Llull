/** Tool-contact rule of fe_springback_report (PHY-16 §5.2): the release of a punch stroke removes the contact pairs of the driven tool. */

import type { AnalysisCase, NonlinearSettings } from '@core/model/analysis';
import { multiplierHistory } from '../nonlinear/history';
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
  /** Pairs active in the release step (kept from the form or added there): the released shape is supported by them. */
  readonly kept: readonly PairRef[];
  /** Message when a pair of a driven part is still active in the release step, else null. */
  readonly problem: string | null;
}

const ref = (pair: ContactPair): PairRef => ({ id: pair.id, name: pair.name, slave: pair.slave.entityId, master: pair.master.entityId });

const activeIn = (pair: ContactPair, stepId: string): boolean => pair.activeSteps === undefined || pair.activeSteps.includes(stepId);

/**
 * Contact of the form -> release transition. A driven part is one the form pushes or holds: the target of a displacement / rotation step up to the form step, an entity with a
 * non-zero displacement constraint, an entity carrying a load whose multiplier is non-zero at the end of the form step. The formed parts (the ones that own the fibre nodes) are not
 * driven tools: a pair of theirs is judged only through its other side. A pair active in the release step (kept from the form or added there) with a driven part is a problem
 * (the tool would still push on or hold the strip); every pair active in the release step is listed as kept.
 * @invariant a case without contact pairs gives empty lists and no problem
 */
export function toolContact(
  analysis: AnalysisCase,
  nonlinear: NonlinearSettings,
  formStep: string,
  releaseStep: string,
  formedParts: ReadonlySet<string>,
): ToolContact {
  const contact = analysis.contact;
  const pairs = (contact?.pairOrder ?? []).flatMap((pairId) => {
    const pair = contact !== undefined && Object.hasOwn(contact.pairs, pairId) ? contact.pairs[pairId] : undefined;
    return pair === undefined ? [] : [pair];
  });
  const upToForm = nonlinear.stepOrder.slice(0, nonlinear.stepOrder.indexOf(formStep) + 1);
  const driven = new Set<string>();
  for (const { id, control } of Object.values(nonlinear.steps))
    if (upToForm.includes(id) && (control.kind === 'displacement' || control.kind === 'rotation')) driven.add(control.target.entityId);
  for (const constraint of Object.values(analysis.constraints))
    if (Object.values(constraint.dofs ?? {}).some((value) => value !== 0)) driven.add(constraint.target.entityId);
  const atForm = multiplierHistory(nonlinear).find((entry) => entry.stepId === formStep)?.end ?? {};
  for (const load of Object.values(analysis.loads))
    if (load.target !== undefined && (atForm[load.loadCase] ?? 0) !== 0) driven.add(load.target.entityId);
  for (const part of formedParts) driven.delete(part);
  const removed = pairs.filter((pair) => activeIn(pair, formStep) && !activeIn(pair, releaseStep)).map(ref);
  const kept = pairs.filter((pair) => activeIn(pair, releaseStep));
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
