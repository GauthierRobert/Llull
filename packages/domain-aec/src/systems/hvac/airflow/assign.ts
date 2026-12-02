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

/** Whether `shares` names exactly the terminals in `terminals` (else the weights are stale: a terminal came or went). */
export const sharesLive = (shares: AirflowRequirement['shares'], terminals: readonly AirTerminal[]): boolean =>
  shares !== undefined &&
  Object.keys(shares).length === terminals.length &&
  terminals.every((terminal) => Object.hasOwn(shares, terminal.id));

/** Flow of each terminal of `requirement`: the weights in `requirement.shares` while they name exactly `terminals`, else equal shares. */
export function terminalFlows(requirement: AirflowRequirement, terminals: readonly AirTerminal[]): Record<string, number> {
  const shares = sharesLive(requirement.shares, terminals) ? requirement.shares : undefined;
  const weight = (terminal: AirTerminal): number => (shares === undefined ? 1 : (shares[terminal.id] as number));
  const total = terminals.reduce((sum, terminal) => sum + weight(terminal), 0);
  return Object.fromEntries(terminals.map((terminal) => [terminal.id, (requirement.flowM3s * weight(terminal)) / total]));
}

/** `hvac` with `requirement` stored (stale shares dropped) and its terminals' design flows set. */
export function withRequirement(hvac: HvacSlice, requirement: AirflowRequirement): HvacSlice {
  const members = terminalsOfSpace(hvac, requirement.systemId, requirement.spaceId);
  const { shares, ...rest } = requirement;
  const stored: AirflowRequirement = sharesLive(shares, members) ? requirement : rest;
  const flows = terminalFlows(stored, members);
  const terminals = Object.fromEntries(
    Object.entries(hvac.terminals).map(([id, terminal]) => [
      id,
      flows[id] === undefined ? terminal : { ...terminal, designFlowM3s: flows[id] },
    ]),
  );
  return { ...hvac, terminals, requirements: { ...hvac.requirements, [stored.id]: stored } };
}

/** Re-splits the requirement of `spaceId` in `systemId` over its current terminals (a terminal was added); null when the space has none. */
export function resplitRequirement(hvac: HvacSlice, systemId: string, spaceId: string): { hvac: HvacSlice; sharesDropped: boolean } | null {
  const requirement = own(hvac.requirements ?? {}, requirementId(systemId, spaceId));
  if (requirement === undefined) return null;
  const next = withRequirement(hvac, requirement);
  return { hvac: next, sharesDropped: requirement.shares !== undefined && next.requirements?.[requirement.id]?.shares === undefined };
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

/** The basis inputs stored in a requirement's `values`; a stored `peopleDensityPerM2` gives the head count of the measured `areaM2`. */
export function ratesOf(values: Readonly<Record<string, number>>, areaM2: number): AirflowRates {
  const rates: AirflowRates = Object.fromEntries(RATE_KEYS.flatMap((key) => (values[key] === undefined ? [] : [[key, values[key]]])));
  const density = values['peopleDensityPerM2'];
  return rates.people === undefined && density !== undefined ? { ...rates, people: density * areaM2 } : rates;
}

const changed = (a: number, b: number): boolean => Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(a));

/** Re-derives the requirements whose space geometry, system air or terminal set changed in `next`; drops those whose space is gone (nothing to do, and cheap, without requirements). */
export function reconcileRequirements(next: CadDocument): { document: CadDocument; notes: string[]; affected: string[] } {
  const requirements = Object.values(getHvac(next).requirements ?? {});
  if (requirements.length === 0) return { document: next, notes: [], affected: [] };
  let hvac = getHvac(next);
  const affected: string[] = [];
  const notes: string[] = [];
  let rederived = 0;
  for (const requirement of requirements) {
    const quantities = spaceQuantities(next, requirement.spaceId, requirement.values['roomHeightMm']);
    if (typeof quantities === 'string') {
      if (!quantities.startsWith('no space or room')) continue;
      const { [requirement.id]: gone, ...kept } = hvac.requirements ?? {};
      void gone;
      hvac = { ...hvac, requirements: kept };
      affected.push(requirement.id);
      notes.push(
        `hvac: dropped the airflow requirement ${requirement.id}: its space or room no longer exists (the terminal flows stay as they are).`,
      );
      continue;
    }
    const system = own(hvac.systems, requirement.systemId);
    if (system === undefined) continue;
    const outcome = airflowOf(
      requirement.basis,
      ratesOf(requirement.values, quantities.areaM2),
      quantities,
      airProperties(system.air).densityKgM3,
    );
    const members = terminalsOfSpace(hvac, requirement.systemId, requirement.spaceId);
    const staleShares = requirement.shares !== undefined && !sharesLive(requirement.shares, members);
    if (!outcome.ok) continue;
    const moved =
      changed(requirement.flowM3s, outcome.flowM3s) ||
      changed(requirement.areaM2, quantities.areaM2) ||
      changed(requirement.volumeM3, quantities.volumeM3);
    if (!moved && !staleShares) continue;
    hvac = withRequirement(hvac, { ...requirement, areaM2: quantities.areaM2, volumeM3: quantities.volumeM3, flowM3s: outcome.flowM3s });
    rederived += 1;
    affected.push(requirement.id);
    appendAll(
      affected,
      terminalsOfSpace(hvac, requirement.systemId, requirement.spaceId).map((terminal) => terminal.id),
    );
    if (staleShares) notes.push(`hvac: the terminals of ${requirement.id} changed: its share weights were dropped (equal split).`);
  }
  if (affected.length === 0) return { document: next, notes: [], affected: [] };
  if (rederived > 0) notes.unshift(`hvac: re-derived the airflow of ${rederived} requirement(s); re-run size_ducts.`);
  return { document: withHvac(next, hvac), notes, affected };
}
