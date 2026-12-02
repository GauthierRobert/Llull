/** `size_ducts` (HVC §4, FR-S3P-04) and `hvac_pressure_drop` (ro): sizing of every run of a system from its terminal flows, and the path drops. */

import { own, ownValues } from '../../shared/own';
import { defineCommand, z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { report } from '@core/commands/noop';
import { refuse } from '../codes';
import { airProperties } from '../flow/air';
import { flowWall, wallOf } from '../flow/covering';
import { ductFlow } from '../flow/ductFlow';
import { sectionLabel } from '../flow/section';
import { SIZING_METHODS, getHvac, withHvac, type DuctRun, type DuctSection, type SizingRecord } from '../model';
import { buildNetwork, SAME_POINT_MM, type RunNode } from '../network/network';
import { systemDrops } from '../network/pressureDrop';
import { sizeRun } from '../network/sizing';
import { withDuctsEntities } from '../route/derive';
import { ductGeometry, onStraight, type DuctGeometry } from '../route/geometry';

const round = (value: number, digits = 4): number => Number(value.toFixed(digits));

/** Components, side terminals and branches of `node` that the elbow tangents of the sized geometry would swallow (placed while the run was auto). */
function misplacedItems(node: RunNode, geometry: DuctGeometry): string[] {
  const end = geometry.lengthMm - SAME_POINT_MM;
  return [
    ...node.components.filter((item) => !onStraight(geometry, item.atMm)).map((item) => item.id),
    ...node.terminals.filter((item) => item.atMm < end && !onStraight(geometry, item.atMm)).map((item) => item.id),
    ...node.children.filter((child) => child.kind === 'branch' && !onStraight(geometry, child.atMm)).map((child) => child.runId),
  ];
}

function sectionFields(section: DuctSection): Record<string, number> {
  if (section.shape === 'round') return { diameterMm: section.diameterMm };
  return section.shape === 'rect'
    ? { widthMm: section.widthMm, depthMm: section.depthMm }
    : { majorMm: section.majorMm, minorMm: section.minorMm };
}

/**
 * @affects systems.hvac.runs[*].section of the system's runs with flow, systems.hvac.sizing[systemId], their derived bodies
 * @invariant flows are the terminal design flows summed upstream; a run takes one size for its inlet (largest) flow; comfort methods round up, transport rounds down; runs without flow stay as they are
 * @failure unknown system -> HVC_SYSTEM_UNKNOWN; no terminal flow -> HVC_NO_FLOW; missing / non-positive target -> HVC_SIZING_INVALID; no spec size fits -> HVC_SIZE_NOT_IN_SPEC; a sized elbow no longer fits its legs, or would swallow a component / side terminal / branch placed while the run was auto -> HVC_ROUTE_INVALID
 */
export const sizeDucts = defineCommand({
  name: 'size_ducts',
  description:
    'Size every duct run of an HVAC system from its terminal flows (summed upstream): method "equal_friction" (targetPaPerM: round diameter with that Altshul-Tsal gradient, rounded UP to the spec), ' +
    '"velocity" (maxVelocityMs, rounded up) or "transport_velocity" (minVelocityMs for fume / grease extract, rounded DOWN). Rect / flat-oval runs take the smallest spec section whose equivalent diameter ' +
    '(equal friction) or area (velocity) covers the round size, within aspectRatioMax (param or spec). Each run gets one size for its inlet flow. A run with a duct lining (set_duct_covering) is sized on its FREE section (spec size minus the lining on every side, lining roughness) and data.runs[].freeLabel names it. data.runs[] = { id, flowM3s, exactDiameterMm, diameterMm | widthMm + depthMm | majorMm + minorMm, velocityMs, gradientPaPerM }. Next: hvac_pressure_drop, check_hvac.',
  params: z.object({
    systemId: z.string().describe('Air system id.'),
    method: z.enum(SIZING_METHODS).describe('Sizing method.'),
    targetPaPerM: z.number().describe('equal_friction: target friction gradient, Pa/m (design basis value).').optional(),
    maxVelocityMs: z.number().describe('velocity: largest velocity, m/s.').optional(),
    minVelocityMs: z.number().describe('transport_velocity: smallest transport velocity, m/s.').optional(),
    aspectRatioMax: z.number().describe('Largest rect / flat-oval aspect ratio (default: the spec value, else none).').optional(),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, reason: string, ids: string[] = [], paths: string[] = []): CommandResult =>
      refuse(doc, 'size_ducts', code, reason, ids, paths);
    const hvac = getHvac(doc);
    const system = own(hvac.systems, params.systemId);
    if (system === undefined) return fail('HVC_SYSTEM_UNKNOWN', `no HVAC system ${params.systemId}`, [params.systemId], ['systemId']);
    const network = buildNetwork(hvac, system.id);
    const flowing = [...network.nodes.values()].filter((node) => (network.totals.get(node.run.id) ?? 0) > 0);
    if (flowing.length === 0) return fail('HVC_NO_FLOW', `system ${system.id} has no terminal with a design flow`, [system.id]);
    const air = airProperties(system.air);
    const rows: Record<string, unknown>[] = [];
    const sized: Record<string, DuctRun> = {};
    for (const node of flowing) {
      const flow = network.totals.get(node.run.id) as number;
      const result = sizeRun(params.method, node.run.shape, flow, params, air, node.spec, wallOf(node.run, node.spec));
      if (typeof result === 'string') return fail('HVC_SIZING_INVALID', result, [], ['method']);
      if (!result.ok) return fail('HVC_SIZE_NOT_IN_SPEC', `run ${node.run.id}: ${result.reason}`, [node.run.id]);
      const geometry = ductGeometry(node.run, node.spec, result.section);
      if (!geometry.ok)
        return fail('HVC_ROUTE_INVALID', `run ${node.run.id} at ${sectionLabel(result.section)}: ${geometry.reason}`, [node.run.id]);
      const misplaced = misplacedItems(node, geometry);
      if (misplaced.length > 0)
        return fail(
          'HVC_ROUTE_INVALID',
          `run ${node.run.id} at ${sectionLabel(result.section)}: ${misplaced.join(', ')} would sit inside an elbow`,
          [node.run.id, ...misplaced],
        );
      sized[node.run.id] = { ...node.run, section: result.section };
      const wall = flowWall(node.run, node.spec, result.section);
      const flowState = ductFlow(flow, wall.section, air, wall.roughnessMm);
      rows.push({
        id: node.run.id,
        flowM3s: flow,
        shape: node.run.shape,
        exactDiameterMm: result.exactDiameterMm,
        ...sectionFields(result.section),
        label: sectionLabel(result.section),
        ...(node.run.liningId === undefined ? {} : { freeLabel: sectionLabel(wall.section) }),
        velocityMs: flowState.velocityMs,
        gradientPaPerM: flowState.gradientPaPerM,
      });
    }
    const record: SizingRecord = {
      method: params.method,
      ...(params.targetPaPerM === undefined ? {} : { targetPaPerM: params.targetPaPerM }),
      ...(params.maxVelocityMs === undefined ? {} : { maxVelocityMs: params.maxVelocityMs }),
      ...(params.minVelocityMs === undefined ? {} : { minVelocityMs: params.minVelocityMs }),
    };
    const unsized = [...network.nodes.keys()].filter((id) => sized[id] === undefined);
    const next = withDuctsEntities(
      withHvac(doc, { ...hvac, runs: { ...hvac.runs, ...sized }, sizing: { ...hvac.sizing, [system.id]: record } }),
      Object.keys(sized),
    );
    const after = getHvac(next);
    return {
      document: next,
      summary: `Sized ${rows.length} run(s) of system ${system.id} by ${params.method}: ${rows.map((row) => `${String(row['id'])} ${round(row['flowM3s'] as number)} m3/s -> ${String(row['label'])}`).join('; ')}${unsized.length === 0 ? '' : `; without flow: ${unsized.join(', ')}`}${network.broken.length === 0 ? '' : `; broken: ${network.broken.map((item) => item.runId).join(', ')}`}.`,
      affected: [...Object.keys(sized), ...Object.keys(sized).flatMap((id) => own(after.runs, id)?.entityIds ?? [])],
      data: { systemId: system.id, method: params.method, runs: rows, unsized, broken: network.broken },
    };
  },
});

/** Pressure-drop report of `systemId` (shared by hvac_pressure_drop and check_hvac). */
export function pressureDropReport(doc: CadDocument, systemId: string): Record<string, unknown> | null {
  const hvac = getHvac(doc);
  const system = own(hvac.systems, systemId);
  if (system === undefined) return null;
  const network = buildNetwork(hvac, systemId);
  const terminals = ownValues(hvac.terminals, hvac.terminalOrder).filter((terminal) => terminal.systemId === systemId);
  const air = airProperties(system.air);
  const { paths, critical, largestKnown } = systemDrops(network, terminals, air);
  return {
    systemId,
    air,
    paths,
    criticalPath:
      critical === null
        ? null
        : {
            terminal: critical.terminalId,
            runId: critical.runId,
            atMm: critical.atMm,
            totalPa: critical.totalPa,
            complete: critical.complete,
            runIds: critical.runIds,
          },
    indexPa: critical === null ? null : critical.totalPa,
    largestKnownPath:
      largestKnown === null ? null : { terminal: largestKnown.terminalId, totalPa: largestKnown.totalPa, complete: largestKnown.complete },
    unsizedRuns: [...new Set(paths.flatMap((path) => path.unsized))],
    unknownLosses: paths.reduce((sum, path) => sum + path.unknown.length, 0),
    broken: network.broken,
  };
}

/**
 * @invariant read-only; Pa; the index path is the largest total and exists only when every path is complete (an unknown loss could change it); balancingPa = index - path, null otherwise
 * @failure unknown system -> HVC_SYSTEM_UNKNOWN
 */
export const hvacPressureDrop = defineCommand({
  name: 'hvac_pressure_drop',
  description:
    'Pressure drop of every path of an HVAC system, source to terminal: duct friction (Darcy, Altshul-Tsal, corner-to-corner lengths), spec elbow / tee / takeoff / transition C x velocity pressure, components and terminal drops. ' +
    'data.paths[] = { terminalId, straightPa, fittingPa, componentPa, terminalPa, totalPa, balancingPa, complete, unknown[] }, data.criticalPath { terminal, totalPa } (index run; null while a path has an unknown loss, then data.largestKnownPath gives the largest sum of known losses). Losses without a coefficient are listed in unknown, never taken as 0; unsized runs give no total.',
  params: z.object({ systemId: z.string().describe('Air system id.') }),
  annotations: { readOnly: true },
  run: (doc, { systemId }): CommandResult => {
    const data = pressureDropReport(doc, systemId);
    if (data === null)
      return refuse(doc, 'hvac_pressure_drop', 'HVC_SYSTEM_UNKNOWN', `no HVAC system ${systemId}`, [systemId], ['systemId']);
    const critical = data['criticalPath'] as { terminal: string; totalPa: number } | null;
    const paths = data['paths'] as unknown[];
    return report(
      doc,
      critical === null
        ? `hvac_pressure_drop ${systemId}: ${paths.length} path(s), no index path (unsized runs: ${(data['unsizedRuns'] as string[]).join(', ') || 'none'}; ${String(data['unknownLosses'])} unknown loss(es)).`
        : `hvac_pressure_drop ${systemId}: ${paths.length} path(s); index path to ${critical.terminal} ${round(critical.totalPa, 3)} Pa.`,
      data,
    );
  },
});
