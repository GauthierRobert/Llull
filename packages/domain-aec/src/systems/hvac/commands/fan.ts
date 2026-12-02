/** `hvac_fan_point` and `jet_fan_count` (HVC §4, FR-HVC-09 / 15, TR-HVC-10): fan operating point on the system curve, and the jet-fan count of a longitudinal ventilation. */

import { own, ownValues } from '../../shared/own';
import { defineCommand, z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { report } from '@core/commands/noop';
import { refuse } from '../codes';
import { airProperties } from '../flow/air';
import { fanOperatingPoint, fanProblem } from '../fan/operatingPoint';
import { fanInput, toFanData } from '../fan/fanInput';
import { getHvac, type FanData } from '../model';
import { buildNetwork, flowAfter } from '../network/network';
import { systemDrops } from '../network/pressureDrop';

/** Design flow and index path drop of `systemId`, or why the system curve cannot be built. */
function systemCurve(
  doc: CadDocument,
  systemId: string,
): { flowM3s: number; indexPa: number; terminalId: string } | { code: string; reason: string } {
  const hvac = getHvac(doc);
  const system = own(hvac.systems, systemId);
  if (system === undefined) return { code: 'HVC_SYSTEM_UNKNOWN', reason: `no HVAC system ${systemId}` };
  const network = buildNetwork(hvac, systemId);
  const terminals = ownValues(hvac.terminals, hvac.terminalOrder).filter(
    (terminal) => terminal.systemId === systemId && network.nodes.has(terminal.runId),
  );
  const flowM3s = terminals.reduce((sum, terminal) => sum + terminal.designFlowM3s, 0);
  if (!(flowM3s > 0)) return { code: 'HVC_NO_FLOW', reason: `system ${systemId} has no terminal with a design flow` };
  const { paths, critical } = systemDrops(network, terminals, airProperties(system.air));
  if (critical === null || critical.totalPa === null || !(critical.totalPa > 0)) {
    const open = paths.filter((path) => !path.complete);
    return {
      code: 'HVC_PATH_INCOMPLETE',
      reason: `the index path of ${systemId} is not known: ${open.length} of ${paths.length} path(s) lack a size or a loss (${open
        .slice(0, 3)
        .map(
          (path) =>
            `${path.terminalId}: ${path.unsized.length > 0 ? `unsized ${path.unsized.join(',')}` : `${path.unknown.length} unknown loss(es)`}`,
        )
        .join('; ')}), or the drop is 0`,
    };
  }
  return { flowM3s, indexPa: critical.totalPa, terminalId: critical.terminalId };
}

const round = (value: number, digits = 4): number => Number(value.toFixed(digits));

/**
 * @invariant read-only; system curve dp = K Q^2 with K = (index path drop + externalStaticPa) / design flow^2 (the design flow = the terminal flows); the fan curve is a monotone cubic through the table (Fritsch-Carlson); the point is the unique crossing inside the table; speedRatio applies the affinity laws; power from the power curve or the efficiency, SFP = P / Q
 * @failure unknown system / fan -> HVC_SYSTEM_UNKNOWN / HVC_RUN_UNKNOWN; no flow -> HVC_NO_FLOW; unsized runs or unknown losses on the index path -> HVC_PATH_INCOMPLETE; bad table, both / neither of fanId and curve, power curve with efficiency, speedRatio <= 0 -> HVC_FAN_INVALID; no crossing inside the table -> HVC_FAN_NO_POINT
 */
export const hvacFanPoint = defineCommand({
  name: 'hvac_fan_point',
  description:
    'Operating point of a fan on an HVAC system: the system curve dp = K Q^2 with K from the index path pressure drop (hvac_pressure_drop, every run sized and every loss known) at the design flow (the terminal flows) plus externalStaticPa for what is not modelled in the ducts (unit casing, coils); ' +
    'the fan curve (curve: >= 3 points { flowM3s, pressurePa }, flow strictly increasing, pressure not increasing; or fanId of a fan component with its curve) interpolated monotone cubic (Fritsch-Carlson); the crossing by bisection. ' +
    'speedRatio applies the affinity laws (Q ~ r, dp ~ r^2, P ~ r^3). Shaft power from powerCurve { flowM3s, powerW } or efficiency (0, 1], else null; sfp = P / Q. data = { designPoint, systemK, operatingPoint { flowM3s, pressurePa, airPowerW, shaftPowerW, sfpWPerM3s }, speedRatio }.',
  annotations: { readOnly: true },
  params: z.object({
    systemId: z.string().describe('Air system id.'),
    fanId: z.string().describe('Id of a fan component (insert_duct_component type "fan"); give this or curve.').optional(),
    curve: fanInput.shape.curve.optional(),
    powerCurve: fanInput.shape.powerCurve,
    efficiency: fanInput.shape.efficiency,
    speedRatio: z.number().describe('Speed as a ratio of the table speed (> 0). Default 1.').optional(),
    externalStaticPa: z
      .number()
      .describe('Pressure at the design flow outside the modelled index path, Pa (>= 0), added to K Q^2.')
      .optional(),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, reason: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refuse(doc, 'hvac_fan_point', code, reason, ids, paths);
    const hvac = getHvac(doc);
    const speedRatio = params.speedRatio === undefined ? 1 : params.speedRatio;
    if (!(speedRatio > 0)) return fail('HVC_FAN_INVALID', 'speedRatio must be > 0', [], ['speedRatio']);
    const external = params.externalStaticPa === undefined ? 0 : params.externalStaticPa;
    if (!(external >= 0)) return fail('HVC_FAN_INVALID', 'externalStaticPa must be >= 0', [], ['externalStaticPa']);
    if ((params.fanId === undefined) === (params.curve === undefined))
      return fail('HVC_FAN_INVALID', 'give exactly one of fanId and curve', [], ['curve']);
    let fan: FanData | undefined;
    if (params.fanId !== undefined) {
      const component = own(hvac.components, params.fanId);
      if (component === undefined || component.fan === undefined)
        return fail('HVC_RUN_UNKNOWN', `no fan component ${params.fanId}`, [params.fanId], ['fanId']);
      if (own(hvac.runs, component.runId)?.systemId !== params.systemId)
        return fail('HVC_FAN_INVALID', `fan ${params.fanId} is not in system ${params.systemId}`, [params.fanId], ['fanId']);
      const network = buildNetwork(hvac, params.systemId);
      const node = network.nodes.get(component.runId);
      const total = [...network.totals.entries()]
        .filter(([id]) => network.nodes.get(id)?.parent === undefined)
        .reduce((sum, [, flow]) => sum + flow, 0);
      const through = node === undefined ? Number.NaN : flowAfter(network, component.runId, component.atMm);
      if (node === undefined || node.parent !== undefined || !(Math.abs(through - total) <= 1e-9 * total))
        return fail(
          'HVC_FAN_INVALID',
          `fan ${params.fanId} does not carry the whole system flow (it sits on a branch or past an offtake: ${+through.toFixed(4)} of ${+total.toFixed(4)} m3/s); give its curve with curve for a system-level point`,
          [params.fanId],
          ['fanId'],
        );
      fan = component.fan;
    } else if (params.curve !== undefined)
      fan = toFanData({
        curve: params.curve,
        ...(params.powerCurve === undefined ? {} : { powerCurve: params.powerCurve }),
        ...(params.efficiency === undefined ? {} : { efficiency: params.efficiency }),
      });
    if (fan === undefined) return fail('HVC_FAN_INVALID', 'no fan data', [], ['curve']);
    const problem = fanProblem(fan);
    if (problem !== null) return fail('HVC_FAN_INVALID', problem, [], ['curve']);
    const system = systemCurve(doc, params.systemId);
    if ('code' in system) return fail(system.code, system.reason, [params.systemId], ['systemId']);
    const designPa = system.indexPa + external;
    const systemK = designPa / (system.flowM3s * system.flowM3s);
    const outcome = fanOperatingPoint(fan, systemK, speedRatio);
    if (!outcome.ok) return fail('HVC_FAN_NO_POINT', outcome.reason, [params.systemId]);
    const { point } = outcome;
    return report(
      doc,
      `hvac_fan_point ${params.systemId}: system K = ${round(systemK, 3)} Pa/(m3/s)^2 (${round(designPa, 2)} Pa at ${round(system.flowM3s)} m3/s via ${system.terminalId}); operating point ${round(point.flowM3s)} m3/s at ${round(point.pressurePa, 2)} Pa (speed ratio ${speedRatio})${point.shaftPowerW === null ? ', no power data' : `, shaft ${round(point.shaftPowerW, 1)} W, SFP ${round(point.sfpWPerM3s ?? 0, 1)} W/(m3/s)`}.`,
      {
        systemId: params.systemId,
        designPoint: {
          flowM3s: system.flowM3s,
          pressurePa: designPa,
          indexPa: system.indexPa,
          externalStaticPa: external,
          indexTerminal: system.terminalId,
        },
        systemK,
        speedRatio,
        operatingPoint: {
          flowM3s: point.flowM3s,
          pressurePa: point.pressurePa,
          airPowerW: point.airPowerW,
          shaftPowerW: point.shaftPowerW,
          sfpWPerM3s: point.sfpWPerM3s,
        },
        flowToDesign: point.flowM3s / system.flowM3s,
      },
    );
  },
});

/**
 * @invariant read-only; count = ceil(T / (t k)) with a small tolerance so an exact ratio does not round up; all inputs are project data
 * @failure non-positive thrusts or an installation factor outside (0, 1] -> HVC_FAN_INVALID
 */
export const jetFanCount = defineCommand({
  name: 'jet_fan_count',
  description:
    'Number of jet fans of a longitudinal car-park / tunnel ventilation (FR-HVC-15): count = ceil(T / (t k)) with the required thrust T (N, from the design fire / critical velocity), the thrust of one fan t (N, maker data) and the installation factor k in (0, 1] (project / maker data). data = { fans, installedThrustN, requiredThrustN }.',
  annotations: { readOnly: true },
  params: z.object({
    requiredThrustN: z.number().describe('Thrust the ventilation must deliver, N (> 0).'),
    fanThrustN: z.number().describe('Installed thrust of one jet fan, N (> 0).'),
    installationFactor: z.number().describe('Installation factor k, 0 < k <= 1 (thrust lost to the installation).'),
  }),
  run: (doc, { requiredThrustN, fanThrustN, installationFactor }): CommandResult => {
    if (!(requiredThrustN > 0) || !(fanThrustN > 0) || !(installationFactor > 0 && installationFactor <= 1))
      return refuse(
        doc,
        'jet_fan_count',
        'HVC_FAN_INVALID',
        'requiredThrustN and fanThrustN must be > 0 and installationFactor in (0, 1]',
        [],
        ['requiredThrustN'],
      );
    const effective = fanThrustN * installationFactor;
    const ratio = requiredThrustN / effective;
    const fans = Math.ceil(ratio - 1e-9);
    return report(
      doc,
      `jet_fan_count: ${fans} fan(s): ceil(${requiredThrustN} / (${fanThrustN} x ${installationFactor})) = ceil(${round(ratio)}), installed thrust ${round(fans * effective, 1)} N.`,
      { fans, installedThrustN: fans * effective, requiredThrustN, ratio },
    );
  },
});
