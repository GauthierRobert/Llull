/** `check_hvac` (HVC §6, FR-S3P-05): open ends, unsized runs, velocity and aspect limits, losses without a model, unverified specs, broken runs. */

import { own } from '../../shared/own';
import { appendAll } from '@lib/appendAll';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { len3, sub3 } from '@lib/vec3';
import { resolveServicePort } from '../../ports/model';
import { airProperties } from '../flow/air';
import { flowWall } from '../flow/covering';
import { ductFlow } from '../flow/ductFlow';
import { aspectRatio, sectionLabel } from '../flow/section';
import { getHvac, type HvacSlice } from '../model';
import { buildNetwork, SAME_POINT_MM, type DuctNetwork, type RunNode } from '../network/network';
import { fittingOf } from '../route/geometry';

export const HVAC_FINDING_CODES = [
  'HVC_OPEN_END',
  'HVC_UNSIZED',
  'HVC_VELOCITY_HIGH',
  'HVC_ASPECT_RATIO',
  'HVC_LOSS_UNKNOWN',
  'HVC_SPEC_UNVERIFIED',
  'HVC_RUN_BROKEN',
  'HVC_NO_FLOW',
] as const;
export type HvacFindingCode = (typeof HVAC_FINDING_CODES)[number];

export interface HvacFinding {
  readonly code: HvacFindingCode;
  readonly severity: 'error' | 'warning';
  readonly message: string;
  readonly ids: readonly string[];
  readonly detail: Readonly<Record<string, number | string | boolean | null>>;
}

/** A duct end on a port must sit on its current position (a moved unit leaves the duct behind), mm: a numerical tolerance. */
const PORT_TOLERANCE_MM = 1e-3;

const samePoint = (a: Vec3, b: Vec3): boolean => len3(sub3(a, b)) <= PORT_TOLERANCE_MM;

const onPort = (doc: CadDocument, portId: string, point: Vec3): boolean => {
  const port = resolveServicePort(doc, portId);
  return port !== null && samePoint(port.position, point);
};

function openEnds(doc: CadDocument, node: RunNode): HvacFinding[] {
  const { run, geometry } = node;
  const findings: HvacFinding[] = [];
  const startPort = run.from.kind === 'port' ? resolveServicePort(doc, run.from.portId) : null;
  const startOpen =
    run.from.kind === 'point' || (run.from.kind === 'port' && (startPort === null || !samePoint(startPort.position, run.start)));
  if (startOpen)
    findings.push({
      code: 'HVC_OPEN_END',
      severity: 'error',
      message: `the start of ${run.id} is connected to nothing`,
      ids: [run.id],
      detail: { end: 'start' },
    });
  const end = geometry.lengthMm - SAME_POINT_MM;
  const endConnected =
    (run.toPortId !== undefined && onPort(doc, run.toPortId, geometry.points.at(-1) as Vec3)) ||
    node.terminals.some((terminal) => terminal.atMm >= end) ||
    node.children.some((child) => child.atMm >= end);
  if (!endConnected)
    findings.push({
      code: 'HVC_OPEN_END',
      severity: 'error',
      message: `the end of ${run.id} is connected to nothing`,
      ids: [run.id],
      detail: { end: 'end' },
    });
  return findings;
}

const unknown = (id: string, owner: string, what: string): HvacFinding => ({
  code: 'HVC_LOSS_UNKNOWN',
  severity: 'error',
  message: `${what} of ${owner} has no loss model`,
  ids: [owner],
  detail: { part: id },
});

function lossFindings(network: DuctNetwork, node: RunNode): HvacFinding[] {
  const { run, spec } = node;
  const findings: HvacFinding[] = [];
  for (const elbow of node.geometry.elbows)
    if (elbow.fitting.lossCoefficient === undefined)
      findings.push(unknown(`${run.id}/elbow-${elbow.index}`, run.id, `elbow row ${elbow.fitting.type}`));
  for (const component of node.components)
    if (component.loss === undefined && component.fan === undefined)
      findings.push(unknown(component.id, component.id, `${component.type}`));
  for (const terminal of node.terminals) {
    if (terminal.loss === undefined) findings.push(unknown(terminal.id, terminal.id, `${terminal.type}`));
    const takeoff = fittingOf(spec, ['takeoff', 'tee'], run.shape);
    if (
      terminal.atMm < node.geometry.lengthMm - SAME_POINT_MM &&
      (takeoff?.lossCoefficient === undefined || takeoff.velocityReference === 'branch')
    )
      findings.push(unknown(`${terminal.id}/takeoff`, terminal.id, 'take-off row'));
  }
  for (const child of node.children) {
    const childRun = network.nodes.get(child.runId)?.run;
    if (child.kind === 'branch' && fittingOf(spec, ['tee', 'takeoff'], run.shape)?.lossCoefficient === undefined)
      findings.push(unknown(`${run.id}>${child.runId}`, child.runId, 'branch tee row'));
    if (
      child.kind === 'continuation' &&
      childRun !== undefined &&
      JSON.stringify(childRun.section) !== JSON.stringify(run.section) &&
      fittingOf(spec, ['transition'], run.shape)?.lossCoefficient === undefined
    )
      findings.push(unknown(`${run.id}>${child.runId}`, child.runId, 'transition row'));
  }
  return findings;
}

function limitFindings(
  node: RunNode,
  flowM3s: number,
  air: ReturnType<typeof airProperties>,
  maxVelocityMs: number | undefined,
): HvacFinding[] {
  const { run, spec } = node;
  if (run.section === 'auto')
    return [{ code: 'HVC_UNSIZED', severity: 'warning', message: `${run.id} is still auto: run size_ducts`, ids: [run.id], detail: {} }];
  const findings: HvacFinding[] = [];
  const limit = maxVelocityMs ?? spec.maxVelocityMs;
  const wall = flowWall(run, spec, run.section);
  const velocity = ductFlow(flowM3s, wall.section, air, wall.roughnessMm).velocityMs;
  if (limit !== undefined && velocity > limit + 1e-9)
    findings.push({
      code: 'HVC_VELOCITY_HIGH',
      severity: 'warning',
      message: `${run.id} (${sectionLabel(run.section)}) carries ${+flowM3s.toFixed(4)} m3/s at ${+velocity.toFixed(3)} m/s, above ${limit} m/s`,
      ids: [run.id],
      detail: {
        velocityMs: velocity,
        limitMs: limit,
        source: maxVelocityMs === undefined ? (spec.maxVelocitySource ?? null) : 'check_hvac param',
      },
    });
  if (spec.aspectRatioMax !== undefined && run.section.shape !== 'round' && aspectRatio(run.section) > spec.aspectRatioMax + 1e-9)
    findings.push({
      code: 'HVC_ASPECT_RATIO',
      severity: 'warning',
      message: `${run.id} (${sectionLabel(run.section)}) has aspect ratio ${+aspectRatio(run.section).toFixed(3)} above ${spec.aspectRatioMax}`,
      ids: [run.id],
      detail: { aspectRatio: aspectRatio(run.section), limit: spec.aspectRatioMax },
    });
  return findings;
}

function specFindings(hvac: HvacSlice, network: DuctNetwork): HvacFinding[] {
  const specIds = [...new Set([...network.nodes.values()].map((node) => node.spec.id))];
  const findings: HvacFinding[] = [];
  for (const specId of specIds) {
    const spec = own(hvac.specs, specId);
    if (spec === undefined) continue;
    const unsourced: string[] = [
      ...spec.fittings
        .filter((fitting) => fitting.lossCoefficient !== undefined && fitting.source === undefined)
        .map((fitting) => fitting.type),
      ...(spec.coverings ?? []).filter((covering) => covering.source === undefined).map((covering) => `covering ${covering.id}`),
    ];
    if (spec.status !== 'approved' || unsourced.length > 0)
      findings.push({
        code: 'HVC_SPEC_UNVERIFIED',
        severity: 'warning',
        message: `spec ${specId}${spec.status !== 'approved' ? ' is a draft' : ''}${unsourced.length > 0 ? `; values without source: ${unsourced.join(', ')}` : ''}`,
        ids: [specId],
        detail: { status: spec.status },
      });
  }
  for (const node of network.nodes.values())
    for (const component of node.components)
      if (component.loss !== undefined && component.loss.source === undefined)
        findings.push({
          code: 'HVC_SPEC_UNVERIFIED',
          severity: 'warning',
          message: `the loss of ${component.type} ${component.id} has no source`,
          ids: [component.id],
          detail: { component: component.type },
        });
  return findings;
}

/** All findings of `systemIds` (every system when undefined), in system then run order. */
export function hvacFindings(doc: CadDocument, systemIds?: readonly string[], maxVelocityMs?: number): HvacFinding[] {
  const hvac = getHvac(doc);
  const findings: HvacFinding[] = [];
  for (const systemId of systemIds ?? hvac.systemOrder) {
    const system = own(hvac.systems, systemId);
    if (system === undefined) continue;
    const network = buildNetwork(hvac, systemId);
    const air = airProperties(system.air);
    for (const broken of network.broken)
      findings.push({
        code: 'HVC_RUN_BROKEN',
        severity: 'error',
        message: `${broken.runId} does not derive: ${broken.reason}`,
        ids: [broken.runId],
        detail: {},
      });
    if (network.nodes.size > 0 && [...network.totals.values()].every((flow) => !(flow > 0)))
      findings.push({
        code: 'HVC_NO_FLOW',
        severity: 'warning',
        message: `system ${systemId} has no terminal flow`,
        ids: [systemId],
        detail: {},
      });
    for (const node of network.nodes.values()) {
      appendAll(findings, openEnds(doc, node));
      appendAll(findings, lossFindings(network, node));
      const flow = network.totals.get(node.run.id) ?? 0;
      if (flow > 0 || node.run.section === 'auto') appendAll(findings, limitFindings(node, flow, air, maxVelocityMs));
    }
    appendAll(findings, specFindings(hvac, network));
  }
  return findings;
}

/**
 * @invariant pure query; limits come from the spec (maxVelocityMs with its source, aspectRatioMax) or the param, never a default; counts.byCode lists every code (0 when absent)
 * @failure none: a document without HVAC has no findings
 */
export const checkHvac = defineCommand({
  name: 'check_hvac',
  description:
    'Check HVAC duct systems: HVC_OPEN_END (a run start / end connected to no port, terminal or run, or no longer on its port after the equipment moved), HVC_UNSIZED (still auto), HVC_VELOCITY_HIGH (above the spec maxVelocityMs or the param), ' +
    'HVC_ASPECT_RATIO (above the spec aspectRatioMax), HVC_LOSS_UNKNOWN (elbow / tee / takeoff / transition row, component or terminal without a loss value), HVC_SPEC_UNVERIFIED (draft spec, loss without source), ' +
    'HVC_RUN_BROKEN, HVC_NO_FLOW. data = { findings: [{ code, severity, message, ids, detail }], counts: { total, errors, byCode } }.',
  annotations: { readOnly: true },
  params: z.object({
    systemId: z.string().describe('Check only this system (default all).').optional(),
    maxVelocityMs: z.number().describe('Velocity limit overriding the spec value, m/s (design basis).').optional(),
  }),
  run: (doc, { systemId, maxVelocityMs }): CommandResult => {
    const findings = hvacFindings(doc, systemId === undefined ? undefined : [systemId], maxVelocityMs);
    const byCode = Object.fromEntries(HVAC_FINDING_CODES.map((code) => [code, findings.filter((finding) => finding.code === code).length]));
    const errors = findings.filter((finding) => finding.severity === 'error').length;
    const present = Object.entries(byCode).filter(([, count]) => count > 0);
    return {
      document: doc,
      summary:
        findings.length === 0
          ? `HVAC check: no findings (${systemId === undefined ? `${getHvac(doc).systemOrder.length} system(s)` : `system ${systemId}`}).`
          : `HVAC check: ${errors} error(s), ${findings.length - errors} warning(s): ${present.map(([code, count]) => `${code} x${count}`).join(', ')}.`,
      affected: [],
      data: { findings, counts: { total: findings.length, errors, byCode } },
    };
  },
});
