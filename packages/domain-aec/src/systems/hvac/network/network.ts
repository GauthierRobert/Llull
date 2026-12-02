/**
 * Duct network of one system (TR-S3P-03 / TR-HVC-04): runs form a tree (a run starts on a port, a point or a position along an earlier run of the system),
 * terminal design flows are summed upstream over the tree, and every run is cut into flow intervals at its terminals and branch points.
 * Runs are routed from the fan / unit outward, so the run start is always the upstream side; supply and extract systems differ in direction, not magnitude.
 * @invariant pure; a run whose parent is missing or in another system is a root of its own; flows in m3/s
 */

import { own, ownValues } from '../../shared/own';
import { getHvac, systemRuns, type AirTerminal, type DuctRun, type HvacComponent, type HvacSlice, type HvacSpec } from '../model';
import { ductGeometry, type DuctGeometry } from '../route/geometry';

/** Positions closer than this are the same point along a run, mm (numerical tolerance). */
export const SAME_POINT_MM = 1e-6;

export interface ChildLink {
  readonly runId: string;
  readonly atMm: number;
  /** `continuation`: in line at the parent's end; `branch`: a tee / take-off on the side. */
  readonly kind: 'branch' | 'continuation';
}

export interface RunNode {
  readonly run: DuctRun;
  readonly spec: HvacSpec;
  readonly geometry: DuctGeometry;
  readonly parent?: { readonly runId: string; readonly atMm: number; readonly kind: ChildLink['kind'] };
  readonly children: readonly ChildLink[];
  readonly terminals: readonly AirTerminal[];
  readonly components: readonly HvacComponent[];
}

export interface DuctNetwork {
  readonly systemId: string;
  readonly nodes: ReadonlyMap<string, RunNode>;
  readonly roots: readonly string[];
  /** Runs that do not derive (spec missing, geometry refused) and are left out. */
  readonly broken: readonly { readonly runId: string; readonly reason: string }[];
  /** Total flow carried by each run (all terminals downstream of its start). */
  readonly totals: ReadonlyMap<string, number>;
}

function linkKind(parent: RunNode | undefined, atMm: number): ChildLink['kind'] {
  return parent !== undefined && atMm >= parent.geometry.lengthMm - SAME_POINT_MM ? 'continuation' : 'branch';
}

/** The network of `systemId` in `hvac`. */
export function buildNetwork(hvac: HvacSlice, systemId: string): DuctNetwork {
  const runs = systemRuns(hvac, systemId);
  const broken: { runId: string; reason: string }[] = [];
  const base = new Map<string, Omit<RunNode, 'children' | 'parent'>>();
  for (const run of runs) {
    const spec = own(hvac.specs, run.specId);
    if (spec === undefined) {
      broken.push({ runId: run.id, reason: `spec ${run.specId} is missing` });
      continue;
    }
    const geometry = ductGeometry(run, spec);
    if (!geometry.ok) {
      broken.push({ runId: run.id, reason: geometry.reason });
      continue;
    }
    const terminals = ownValues(hvac.terminals, hvac.terminalOrder).filter((terminal) => terminal.runId === run.id);
    const components = ownValues(hvac.components, hvac.componentOrder).filter((component) => component.runId === run.id);
    base.set(run.id, { run, spec, geometry, terminals, components });
  }
  const children = new Map<string, ChildLink[]>();
  const nodes = new Map<string, RunNode>();
  for (const [runId, node] of base) {
    const from = node.run.from;
    if (from.kind !== 'run' || !base.has(from.runId)) continue;
    const kind = linkKind(base.get(from.runId) as RunNode, from.atMm);
    children.set(from.runId, [...(children.get(from.runId) ?? []), { runId, atMm: from.atMm, kind }]);
  }
  const roots: string[] = [];
  for (const [runId, node] of base) {
    const from = node.run.from;
    const parentNode = from.kind === 'run' ? base.get(from.runId) : undefined;
    const parent =
      from.kind === 'run' && parentNode !== undefined
        ? { runId: from.runId, atMm: from.atMm, kind: linkKind(parentNode as RunNode, from.atMm) }
        : undefined;
    if (parent === undefined) roots.push(runId);
    nodes.set(runId, { ...node, children: children.get(runId) ?? [], ...(parent === undefined ? {} : { parent }) });
  }
  const totals = new Map<string, number>();
  const total = (runId: string): number => {
    const known = totals.get(runId);
    if (known !== undefined) return known;
    const node = nodes.get(runId) as RunNode;
    const value =
      node.terminals.reduce((sum, terminal) => sum + terminal.designFlowM3s, 0) +
      node.children.reduce((sum, child) => sum + total(child.runId), 0);
    totals.set(runId, value);
    return value;
  };
  for (const runId of nodes.keys()) total(runId);
  return { systemId, nodes, roots, broken, totals };
}

/** The network of `systemId` in `doc`. */
export const networkOf = (doc: Parameters<typeof getHvac>[0], systemId: string): DuctNetwork => buildNetwork(getHvac(doc), systemId);

/** Flow in run `runId` just downstream of `atMm`: every terminal and child beyond that point. */
export function flowAfter(network: DuctNetwork, runId: string, atMm: number): number {
  const node = network.nodes.get(runId);
  if (node === undefined) return 0;
  const beyond = atMm + SAME_POINT_MM;
  return (
    node.terminals.reduce((sum, terminal) => (terminal.atMm > beyond ? sum + terminal.designFlowM3s : sum), 0) +
    node.children.reduce((sum, child) => (child.atMm > beyond ? sum + (network.totals.get(child.runId) ?? 0) : sum), 0)
  );
}

/** Flow intervals of `runId` over [0, toMm]: cut at terminals and branch points, each with the flow it carries. */
export function flowIntervals(network: DuctNetwork, runId: string, toMm: number): { fromMm: number; toMm: number; flowM3s: number }[] {
  const node = network.nodes.get(runId);
  if (node === undefined) return [];
  const cuts = [0, toMm, ...node.terminals.map((terminal) => terminal.atMm), ...node.children.map((child) => child.atMm)]
    .filter((at) => at >= 0 && at <= toMm + SAME_POINT_MM)
    .sort((a, b) => a - b)
    .filter((at, k, all) => k === 0 || at - (all[k - 1] as number) > SAME_POINT_MM);
  return cuts
    .slice(1)
    .map((end, k) => ({ fromMm: cuts[k] as number, toMm: Math.min(end, toMm), flowM3s: flowAfter(network, runId, cuts[k] as number) }));
}

/** Run ids from the root down to `runId`. */
export function pathToRoot(network: DuctNetwork, runId: string): string[] {
  const chain: string[] = [];
  let current: string | undefined = runId;
  while (current !== undefined && !chain.includes(current)) {
    chain.unshift(current);
    current = network.nodes.get(current)?.parent?.runId;
  }
  return chain;
}
