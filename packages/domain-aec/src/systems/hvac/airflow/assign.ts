/**
 * Airflow requirements of spaces on the terminals that serve them (FR-HVC-05): a requirement stores the basis, its inputs and the flow; the terminals of the
 * system whose `spaceId` is the space share that flow (equally, or by the stored weights). `reconcileRequirements` re-derives requirement and terminals when the
 * space geometry changed (a moved wall, a resized volume) or the system air did. Pure.
 * @invariant a terminal flow is requirement flow x weight / sum of weights; sizing and pressure results are NOT re-run (the notes say so)
 */

import { own, ownValues } from '../../shared/own';
import type { CadDocument } from '@core/model/types';
import { appendAll } from '@lib/appendAll';
import { airProperties } from '../flow/air';
import { getHvac, withHvac, type AirflowRequirement, type AirTerminal, type HvacSlice } from '../model';
import { airflowOf, type AirflowRates } from './bases';
import { spaceQuantities } from './spaceQuantities';

export const requirementId = (systemId: string, spaceId: string): string => `${systemId}/${spaceId}`;

/** Terminals of `systemId` that serve `spaceId`, in terminal order. */
export const terminalsOfSpace = (hvac: HvacSlice, systemId: string, spaceId: string): AirTerminal[] =>
  ownValues(hvac.terminals, hvac.terminalOrder).filter((terminal) => terminal.systemId === systemId && terminal.spaceId === spaceId);

/** Flow of each terminal of `requirement`: equal shares, or the weights in `requirement.shares`. */
export function terminalFlows(requirement: AirflowRequirement, terminals: readonly AirTerminal[]): Record<string, number> {
  const weight = (terminal: AirTerminal): number => (requirement.shares === undefined ? 1 : (requirement.shares[terminal.id] as number));
  const total = terminals.reduce((sum, terminal) => sum + weight(terminal), 0);
  return Object.fromEntries(terminals.map((terminal) => [terminal.id, (requirement.flowM3s * weight(terminal)) / total]));
}

/** `hvac` with `requirement` stored and its terminals' design flows set. */
export function withRequirement(hvac: HvacSlice, requirement: AirflowRequirement): HvacSlice {
  const flows = terminalFlows(requirement, terminalsOfSpace(hvac, requirement.systemId, requirement.spaceId));
  const terminals = Object.fromEntries(
    Object.entries(hvac.terminals).map(([id, terminal]) => [
      id,
      flows[id] === undefined ? terminal : { ...terminal, designFlowM3s: flows[id] },
    ]),
  );
  return { ...hvac, terminals, requirements: { ...hvac.requirements, [requirement.id]: requirement } };
}

const RATE_KEYS: readonly (keyof AirflowRates)[] = [
  'ach',
  'people',
  'rpLsPerPerson',
  'raLsPerM2',
  'zoneEffectiveness',
  'qpLsPerPerson',
  'qbLsPerM2',
  'loadW',
  'deltaTK',
  'specificHeatJPerKgK',
];

/** The basis inputs stored in a requirement's `values`. */
export const ratesOf = (values: Readonly<Record<string, number>>): AirflowRates =>
  Object.fromEntries(RATE_KEYS.flatMap((key) => (values[key] === undefined ? [] : [[key, values[key]]])));

const changed = (a: number, b: number): boolean => Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(a));

/** Re-derives the requirements whose space geometry or system air changed in `next` (nothing to do, and cheap, without requirements). */
export function reconcileRequirements(next: CadDocument): { document: CadDocument; notes: string[]; affected: string[] } {
  const requirements = Object.values(getHvac(next).requirements ?? {});
  if (requirements.length === 0) return { document: next, notes: [], affected: [] };
  let hvac = getHvac(next);
  const affected: string[] = [];
  let rederived = 0;
  for (const requirement of requirements) {
    const quantities = spaceQuantities(next, requirement.spaceId, requirement.values['roomHeightMm']);
    const system = own(hvac.systems, requirement.systemId);
    if (typeof quantities === 'string' || system === undefined) continue;
    const outcome = airflowOf(requirement.basis, ratesOf(requirement.values), quantities, airProperties(system.air).densityKgM3);
    if (
      !outcome.ok ||
      !(
        changed(requirement.flowM3s, outcome.flowM3s) ||
        changed(requirement.areaM2, quantities.areaM2) ||
        changed(requirement.volumeM3, quantities.volumeM3)
      )
    )
      continue;
    hvac = withRequirement(hvac, { ...requirement, areaM2: quantities.areaM2, volumeM3: quantities.volumeM3, flowM3s: outcome.flowM3s });
    rederived += 1;
    affected.push(requirement.id);
    appendAll(
      affected,
      terminalsOfSpace(hvac, requirement.systemId, requirement.spaceId).map((terminal) => terminal.id),
    );
  }
  return affected.length === 0
    ? { document: next, notes: [], affected: [] }
    : {
        document: withHvac(next, hvac),
        notes: [`hvac: re-derived the airflow of ${rederived} requirement(s) after a space change; re-run size_ducts.`],
        affected,
      };
}
