/**
 * Path pressure drop of a duct system (FR-S3P-04, TR-HVC-05, §5.1): for each terminal, from the system source to the terminal: Darcy friction of every flow
 * interval (Altshul-Tsal on Dh, real velocity Q / A, corner-to-corner length), spec elbow C x pv, components (C x pv or a rated drop scaled by (Q / Qr)^2),
 * the junction into each branch (spec tee / takeoff C x pv of the upstream duct), transitions between in-line runs of different section (C x the larger pv),
 * the side take-off of a terminal and the terminal's own drop. A loss without a coefficient is listed as unknown (HVC_LOSS_UNKNOWN), never taken as 0.
 * A lined run flows through its free section with the lining roughness (flow/covering.ts). A fan component adds no path loss (its rise is hvac_fan_point). The straight-through loss past a tee / take-off is not modelled (the spec rows give branch coefficients). The index (critical) path has the largest total
 * balancing = index total - path total. A fitting row may refer its C to the branch velocity (`velocityReference: "branch"`, as ASHRAE DFDB branch
 * coefficients Cb), else to the upstream duct.
 * @invariant pure; Pa; a path through an unsized run has no total (unsized lists the runs)
 */

import type { AirProperties } from '../flow/air';
import { flowWall } from '../flow/covering';
import { ductFlow, velocityPressure } from '../flow/ductFlow';
import { sectionArea } from '../flow/section';
import type { AirTerminal, DuctSection, HvacComponent, HvacFitting, LossModel } from '../model';
import { fittingOf } from '../route/geometry';
import { flowAfter, flowIntervals, pathToRoot, SAME_POINT_MM, type DuctNetwork, type RunNode } from './network';

export interface UnknownLoss {
  readonly kind: 'elbow' | 'branch' | 'transition' | 'takeoff' | 'component' | 'terminal';
  readonly id: string;
  readonly reason: string;
}

export interface PathDrop {
  readonly terminalId: string;
  readonly runId: string;
  readonly atMm: number;
  readonly runIds: readonly string[];
  readonly lengthMm: number;
  readonly straightPa: number;
  readonly fittingPa: number;
  readonly componentPa: number;
  readonly terminalPa: number;
  /** Sum of the known losses; null when a run on the path is unsized. */
  readonly totalPa: number | null;
  readonly complete: boolean;
  readonly unknown: readonly UnknownLoss[];
  readonly unsized: readonly string[];
}

interface Accumulator {
  lengthMm: number;
  straightPa: number;
  fittingPa: number;
  componentPa: number;
  terminalPa: number;
  readonly unknown: UnknownLoss[];
}

const pvOf = (air: AirProperties, flowM3s: number, section: DuctSection): number =>
  velocityPressure(air, Math.abs(flowM3s) / (sectionArea(section) * 1e-6));

/** Pressure drop of a loss model at `flowM3s` with velocity pressure `pv`, or null when the model is absent. */
export function lossPa(loss: LossModel | undefined, flowM3s: number, pv: number): number | null {
  if (loss === undefined) return null;
  if (loss.kind === 'coefficient') return loss.c * pv;
  return loss.atM3s > 0 ? loss.dpPa * (flowM3s / loss.atM3s) * (flowM3s / loss.atM3s) : null;
}

function fittingLoss(acc: Accumulator, fitting: HvacFitting | undefined, pv: number, kind: UnknownLoss['kind'], id: string): void {
  if (fitting?.lossCoefficient === undefined) {
    acc.unknown.push({ kind, id, reason: fitting === undefined ? 'no spec row' : `spec row ${fitting.type} has no lossCoefficient` });
    return;
  }
  acc.fittingPa += fitting.lossCoefficient * pv;
}

/** Losses along run `node` from its start to `toMm`. */
function runLosses(network: DuctNetwork, node: RunNode, sheet: DuctSection, toMm: number, air: AirProperties, acc: Accumulator): void {
  const { section, roughnessMm } = flowWall(node.run, node.spec, sheet);
  for (const interval of flowIntervals(network, node.run.id, toMm)) {
    const length = interval.toMm - interval.fromMm;
    acc.lengthMm += length;
    acc.straightPa += (ductFlow(interval.flowM3s, section, air, roughnessMm).gradientPaPerM * length) / 1000;
  }
  for (const elbow of node.geometry.elbows) {
    if (elbow.atMm >= toMm - SAME_POINT_MM) continue;
    fittingLoss(
      acc,
      elbow.fitting,
      pvOf(air, flowAfter(network, node.run.id, elbow.atMm), section),
      'elbow',
      `${node.run.id}/elbow-${elbow.index}`,
    );
  }
  for (const component of node.components) {
    if (component.atMm >= toMm - SAME_POINT_MM) continue;
    componentLoss(network, node, component, section, air, acc);
  }
}

function componentLoss(
  network: DuctNetwork,
  node: RunNode,
  component: HvacComponent,
  section: DuctSection,
  air: AirProperties,
  acc: Accumulator,
): void {
  if (component.fan !== undefined) return;
  const flow = flowAfter(network, node.run.id, component.atMm);
  const value = lossPa(component.loss, flow, pvOf(air, flow, section));
  if (value === null) acc.unknown.push({ kind: 'component', id: component.id, reason: 'no loss model' });
  else acc.componentPa += value;
}

/** Junction loss where `child` leaves its parent. */
function junctionLoss(network: DuctNetwork, parent: RunNode, child: RunNode, air: AirProperties, acc: Accumulator): void {
  const link = child.parent;
  if (link === undefined || parent.run.section === 'auto' || child.run.section === 'auto') return;
  const upstream = flowAfter(network, parent.run.id, link.atMm - 2 * SAME_POINT_MM);
  const parentFree = flowWall(parent.run, parent.spec, parent.run.section).section;
  const childFree = flowWall(child.run, child.spec, child.run.section).section;
  const pvUp = pvOf(air, upstream, parentFree);
  if (link.kind === 'branch') {
    const row = fittingOf(parent.spec, ['tee', 'takeoff'], parent.run.shape);
    const pv = row?.velocityReference === 'branch' ? pvOf(air, network.totals.get(child.run.id) ?? 0, childFree) : pvUp;
    fittingLoss(acc, row, pv, 'branch', `${parent.run.id}>${child.run.id}`);
    return;
  }
  if (JSON.stringify(parent.run.section) === JSON.stringify(child.run.section)) return;
  const pvDown = pvOf(air, network.totals.get(child.run.id) ?? 0, childFree);
  fittingLoss(
    acc,
    fittingOf(parent.spec, ['transition'], parent.run.shape),
    Math.max(pvUp, pvDown),
    'transition',
    `${parent.run.id}>${child.run.id}`,
  );
}

/** The drop of the path to `terminal`. */
export function pathDrop(network: DuctNetwork, terminal: AirTerminal, air: AirProperties): PathDrop {
  const runIds = pathToRoot(network, terminal.runId);
  const acc: Accumulator = { lengthMm: 0, straightPa: 0, fittingPa: 0, componentPa: 0, terminalPa: 0, unknown: [] };
  const unsized = runIds.filter((id) => network.nodes.get(id)?.run.section === 'auto');
  if (unsized.length === 0) {
    runIds.forEach((runId, k) => {
      const node = network.nodes.get(runId) as RunNode;
      const next = runIds[k + 1];
      const link = next === undefined ? undefined : network.nodes.get(next)?.parent;
      const toMm = link === undefined ? terminal.atMm : link.atMm;
      runLosses(network, node, node.run.section as DuctSection, toMm, air, acc);
      if (next !== undefined) junctionLoss(network, node, network.nodes.get(next) as RunNode, air, acc);
    });
    terminalLosses(network, terminal, air, acc);
  }
  const total = acc.straightPa + acc.fittingPa + acc.componentPa + acc.terminalPa;
  return {
    terminalId: terminal.id,
    runId: terminal.runId,
    atMm: terminal.atMm,
    runIds,
    lengthMm: acc.lengthMm,
    straightPa: acc.straightPa,
    fittingPa: acc.fittingPa,
    componentPa: acc.componentPa,
    terminalPa: acc.terminalPa,
    totalPa: unsized.length === 0 ? total : null,
    complete: unsized.length === 0 && acc.unknown.length === 0,
    unknown: acc.unknown,
    unsized,
  };
}

function terminalLosses(network: DuctNetwork, terminal: AirTerminal, air: AirProperties, acc: Accumulator): void {
  const node = network.nodes.get(terminal.runId) as RunNode;
  const section = flowWall(node.run, node.spec, node.run.section as DuctSection).section;
  if (terminal.atMm < node.geometry.lengthMm - SAME_POINT_MM) {
    const upstream = flowAfter(network, node.run.id, terminal.atMm - 2 * SAME_POINT_MM);
    const row = fittingOf(node.spec, ['takeoff', 'tee'], node.run.shape);
    if (row?.velocityReference === 'branch')
      acc.unknown.push({
        kind: 'takeoff',
        id: terminal.id,
        reason: `spec row ${row.type} refers C to the branch velocity, and a side terminal has no branch duct`,
      });
    else fittingLoss(acc, row, pvOf(air, upstream, section), 'takeoff', terminal.id);
  }
  const value = lossPa(terminal.loss, terminal.designFlowM3s, 0);
  if (value === null) acc.unknown.push({ kind: 'terminal', id: terminal.id, reason: 'no pressure drop given (pressureDropPa)' });
  else acc.terminalPa += value;
}

/** Every path of the network (terminal order), the index path (only when every path is complete: an unknown loss could change it) and the balancing drop of each path; `largestKnown` is the largest sum of known losses for an incomplete network. */
export function systemDrops(
  network: DuctNetwork,
  terminals: readonly AirTerminal[],
  air: AirProperties,
): { paths: (PathDrop & { balancingPa: number | null })[]; critical: PathDrop | null; largestKnown: PathDrop | null } {
  const paths = terminals.filter((terminal) => network.nodes.has(terminal.runId)).map((terminal) => pathDrop(network, terminal, air));
  const largest = (candidates: readonly PathDrop[]): PathDrop | null =>
    candidates.reduce<PathDrop | null>(
      (best, path) => (path.totalPa !== null && (best === null || (path.totalPa as number) > (best.totalPa as number)) ? path : best),
      null,
    );
  const complete = paths.filter((path) => path.complete);
  const critical = complete.length === paths.length ? largest(paths) : null;
  return {
    paths: paths.map((path) => ({
      ...path,
      balancingPa: critical === null || !path.complete ? null : (critical.totalPa as number) - (path.totalPa as number),
    })),
    critical,
    largestKnown: critical === null ? largest(paths) : critical,
  };
}
