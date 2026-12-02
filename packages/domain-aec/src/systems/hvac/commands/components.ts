/** `insert_duct_component` and `add_air_terminal` (HVC §4, FR-S3P-03): inline dampers, silencers, VAV boxes, filters, coils, and air terminals with a design flow. */

import { own } from '../../shared/own';
import { maxOf } from '@lib/arrayExtrema';
import { defineCommand, z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { nextId } from '@lib/id';
import { refuse } from '../codes';
import { resplitRequirement, terminalsOfSpace } from '../airflow/assign';
import { fanInput, toFanData } from '../fan/fanInput';
import { fanProblem } from '../fan/operatingPoint';
import { sectionSize } from '../flow/section';
import {
  COMPONENT_TYPES,
  TERMINAL_TYPES,
  getHvac,
  withHvac,
  type DuctRun,
  type HvacComponent,
  type HvacSpec,
  type LossModel,
  type AirTerminal,
  type HvacSlice,
} from '../model';
import { withDuctEntities } from '../route/derive';
import { displaySection } from '../route/entities';
import { alongOf, ductGeometry, fittingOf, onStraight, type DuctGeometry } from '../route/geometry';
import { SAME_POINT_MM } from '../network/network';

const atSchema = z
  .object({
    leg: z.number().describe('Leg index of the run (0 = first).'),
    distance: z.number().describe('Distance from the start corner of the leg, mm.'),
  })
  .describe('Position on the run: leg and distance along it.');

type Fail = (code: string, reason: string, ids?: string[], paths?: string[]) => CommandResult;

interface Located {
  readonly run: DuctRun;
  readonly spec: HvacSpec;
  readonly geometry: DuctGeometry;
}

function locate(doc: CadDocument, runId: string, fail: Fail): Located | CommandResult {
  if (doc.units !== 'mm') return fail('HVC_UNITS_UNSUPPORTED', 'the document is not in mm');
  const hvac = getHvac(doc);
  const run = own(hvac.runs, runId);
  const spec = run === undefined ? undefined : own(hvac.specs, run.specId);
  if (run === undefined || spec === undefined) return fail('HVC_RUN_UNKNOWN', `no duct run ${runId}`, [runId], ['runId']);
  const geometry = ductGeometry(run, spec);
  if (!geometry.ok) return fail('HVC_ROUTE_INVALID', `run ${runId} does not derive: ${geometry.reason}`, [runId]);
  return { run, spec, geometry };
}

/** The loss model of the params, or why it is invalid (both forms / partial rated / negative). */
function lossOf(params: {
  lossCoefficient?: number | undefined;
  lossSource?: string | undefined;
  ratedPressureDropPa?: number | undefined;
  ratedFlowM3s?: number | undefined;
}): LossModel | undefined | string {
  const coefficient = params.lossCoefficient !== undefined;
  const rated = params.ratedPressureDropPa !== undefined || params.ratedFlowM3s !== undefined;
  const source = params.lossSource === undefined ? {} : { source: params.lossSource };
  if (coefficient && rated) return 'give lossCoefficient or a rated drop, not both';
  if (coefficient)
    return (params.lossCoefficient as number) >= 0
      ? { kind: 'coefficient', c: params.lossCoefficient as number, ...source }
      : 'lossCoefficient must be >= 0';
  if (!rated) return undefined;
  const [dp, at] = [params.ratedPressureDropPa, params.ratedFlowM3s];
  return dp !== undefined && at !== undefined && dp >= 0 && at > 0
    ? { kind: 'rated', dpPa: dp, atM3s: at, ...source }
    : 'a rated drop needs ratedPressureDropPa >= 0 and ratedFlowM3s > 0';
}

const lossParams = {
  lossCoefficient: z.number().describe('Loss coefficient C (drop = C x velocity pressure of the duct); project / maker data.').optional(),
  lossSource: z.string().describe('Source of the loss value (maker data sheet, ASHRAE DFDB fitting id).').optional(),
  ratedPressureDropPa: z.number().describe('Drop at the rated flow, Pa (scaled by (Q / Qr)^2).').optional(),
  ratedFlowM3s: z.number().describe('Rated flow of ratedPressureDropPa, m3/s.').optional(),
};

/**
 * @affects systems.hvac.components[new id], the run's derived bodies
 * @invariant the component sits on a straight stretch of the run, its loss is a model (coefficient or rated) or absent (HVC_LOSS_UNKNOWN in check_hvac), never a default
 * @failure unknown run -> HVC_RUN_UNKNOWN; position off the leg, at an elbow or at an end -> HVC_POSITION_INVALID; both / partial loss forms -> HVC_LOSS_INVALID; fan without valid fan data, fan data on another type, or a fan with a loss -> HVC_FAN_INVALID
 */
export const insertDuctComponent = defineCommand({
  name: 'insert_duct_component',
  description:
    'Insert an inline HVAC component on a duct run at { leg, distance }: volume_damper, fire_damper, smoke_damper, fire_smoke_damper, silencer, vav, filter, coil or fan (fan = its curve; used by hvac_fan_point, exported as IfcFan, no path loss), with its loss as lossCoefficient (C x velocity pressure) or ratedPressureDropPa at ratedFlowM3s. ' +
    'lengthMm is its length along the duct (display; default the duct size). Fire dampers carry fireRatingMin. hvac_pressure_drop adds the loss to every path through it.',
  params: z.object({
    runId: z.string().describe('Duct run id.'),
    at: atSchema,
    type: z.enum(COMPONENT_TYPES).describe('Component type.'),
    lengthMm: z.number().describe('Length along the duct, mm (> 0).').optional(),
    fireRatingMin: z.number().describe('Fire rating of a fire / smoke damper, minutes.').optional(),
    fan: fanInput
      .optional()
      .describe('Required for type "fan", refused otherwise: the fan curve (hvac_fan_point fanId uses it); a fan carries no loss value.'),
    ...lossParams,
  }),
  run: (doc, params): CommandResult => {
    const fail: Fail = (code, reason, ids = [], paths = []) => refuse(doc, 'insert_duct_component', code, reason, ids, paths);
    const located = locate(doc, params.runId, fail);
    if ('document' in located) return located;
    const { run, spec, geometry } = located;
    const atMm = alongOf(geometry, params.at.leg, params.at.distance);
    if (atMm === null || !(atMm > SAME_POINT_MM && atMm < geometry.lengthMm - SAME_POINT_MM) || !onStraight(geometry, atMm))
      return fail(
        'HVC_POSITION_INVALID',
        `{ leg ${params.at.leg}, distance ${params.at.distance} } is not an interior straight point of ${run.id}`,
        [run.id],
        ['at'],
      );
    const loss = lossOf(params);
    if (typeof loss === 'string') return fail('HVC_LOSS_INVALID', loss, [], ['lossCoefficient']);
    if ((params.type === 'fan') !== (params.fan !== undefined))
      return fail('HVC_FAN_INVALID', 'a fan needs fan data, and only a fan takes it', [], ['fan']);
    const fan = params.fan === undefined ? undefined : toFanData(params.fan);
    const fanIssue = fan === undefined ? null : fanProblem(fan);
    if (fanIssue !== null) return fail('HVC_FAN_INVALID', fanIssue, [], ['fan']);
    if (fan !== undefined && loss !== undefined)
      return fail('HVC_FAN_INVALID', 'a fan carries no loss value (its rise is the fan point)', [], ['lossCoefficient']);
    if (params.lengthMm !== undefined && !(params.lengthMm > 0))
      return fail('HVC_POSITION_INVALID', 'lengthMm must be > 0', [], ['lengthMm']);
    const drawn = displaySection(run, spec);
    const component: HvacComponent = {
      id: nextId('hcomp'),
      runId: run.id,
      atMm,
      type: params.type,
      lengthMm: params.lengthMm ?? (drawn === null ? 1 : maxOf(sectionSize(drawn))),
      ...(loss === undefined ? {} : { loss }),
      ...(params.fireRatingMin === undefined ? {} : { fireRatingMin: params.fireRatingMin }),
      ...(fan === undefined ? {} : { fan }),
    };
    const hvac = getHvac(doc);
    const next = withDuctEntities(
      withHvac(doc, {
        ...hvac,
        components: { ...hvac.components, [component.id]: component },
        componentOrder: [...hvac.componentOrder, component.id],
      }),
      run.id,
    );
    return {
      document: next,
      summary: `Inserted ${params.type} ${component.id} on ${run.id} at ${+atMm.toFixed(3)} mm (${fan !== undefined ? `fan curve of ${fan.curve.length} points` : loss === undefined ? 'no loss model: HVC_LOSS_UNKNOWN' : loss.kind === 'coefficient' ? `C = ${loss.c}` : `${loss.dpPa} Pa at ${loss.atM3s} m3/s`}).`,
      affected: [component.id, run.id, ...(own(getHvac(next).runs, run.id)?.entityIds ?? [])],
      data: { componentId: component.id, atMm },
    };
  },
});

/** Whether the end of `run` is free for a terminal. */
function endFree(doc: CadDocument, run: DuctRun, geometry: DuctGeometry): boolean {
  const hvac = getHvac(doc);
  const end = geometry.lengthMm - SAME_POINT_MM;
  return (
    run.toPortId === undefined &&
    !Object.values(hvac.terminals).some((terminal) => terminal.runId === run.id && terminal.atMm >= end) &&
    !Object.values(hvac.runs).some((other) => other.from.kind === 'run' && other.from.runId === run.id && other.from.atMm >= end)
  );
}

/**
 * @affects systems.hvac.terminals[new id], the run's derived bodies
 * @invariant a terminal sits on the run end (port "end") or on a straight stretch as a side take-off (the spec takeoff / tee row); flows sum upstream in size_ducts
 * @failure unknown run -> HVC_RUN_UNKNOWN; designFlowM3s <= 0 or a taken end -> HVC_POSITION_INVALID; side take-off without a spec row -> HVC_NO_FITTING
 */
export const addAirTerminal = defineCommand({
  name: 'add_air_terminal',
  description:
    'Place an air terminal (diffuser, grille, louvre, nozzle) with its design flow on a duct run: port "end" (on the open run end) or at { leg, distance } (a side take-off: the spec needs a takeoff or tee row). ' +
    'pressureDropPa is its drop at the design flow (maker data; without it hvac_pressure_drop lists it as unknown). size_ducts sums the terminal flows upstream.',
  params: z.object({
    runId: z.string().describe('Duct run id.'),
    port: z.enum(['end']).describe('Place on the run end.').optional(),
    at: atSchema.optional(),
    type: z.enum(TERMINAL_TYPES).describe('Terminal type.'),
    designFlowM3s: z.number().describe('Design air flow, m3/s (> 0).'),
    pressureDropPa: z.number().describe('Pressure drop at the design flow, Pa (maker data).').optional(),
    spaceId: z.string().describe('Space / room the terminal serves (traceability).').optional(),
  }),
  run: (doc, params): CommandResult => {
    const fail: Fail = (code, reason, ids = [], paths = []) => refuse(doc, 'add_air_terminal', code, reason, ids, paths);
    const located = locate(doc, params.runId, fail);
    if ('document' in located) return located;
    const { run, spec, geometry } = located;
    if (!(params.designFlowM3s > 0)) return fail('HVC_POSITION_INVALID', 'designFlowM3s must be > 0', [], ['designFlowM3s']);
    if (params.pressureDropPa !== undefined && !(params.pressureDropPa >= 0))
      return fail('HVC_LOSS_INVALID', 'pressureDropPa must be >= 0', [], ['pressureDropPa']);
    if ((params.port === undefined) === (params.at === undefined))
      return fail('HVC_POSITION_INVALID', 'give port "end" or at { leg, distance }', [], ['at']);
    let atMm = geometry.lengthMm;
    if (params.at !== undefined) {
      const along = alongOf(geometry, params.at.leg, params.at.distance);
      if (along === null || !(along > SAME_POINT_MM) || !onStraight(geometry, along))
        return fail(
          'HVC_POSITION_INVALID',
          `{ leg ${params.at.leg}, distance ${params.at.distance} } is not a straight point of ${run.id}`,
          [run.id],
          ['at'],
        );
      atMm = along;
    }
    const atEnd = atMm >= geometry.lengthMm - SAME_POINT_MM;
    if (atEnd && !endFree(doc, run, geometry))
      return fail('HVC_POSITION_INVALID', `the end of ${run.id} is already connected`, [run.id], ['port']);
    if (!atEnd && fittingOf(spec, ['takeoff', 'tee'], run.shape) === undefined)
      return fail('HVC_NO_FITTING', `spec ${spec.id} has no takeoff / tee row for ${run.shape} ducts`, [spec.id], ['at']);
    const terminal: AirTerminal = {
      id: nextId('aterm'),
      systemId: run.systemId,
      runId: run.id,
      atMm: atEnd ? geometry.lengthMm : atMm,
      type: params.type,
      designFlowM3s: params.designFlowM3s,
      ...(params.pressureDropPa === undefined ? {} : { loss: { kind: 'rated', dpPa: params.pressureDropPa, atM3s: params.designFlowM3s } }),
      ...(params.spaceId === undefined ? {} : { spaceId: params.spaceId }),
    };
    const hvac = getHvac(doc);
    const added: HvacSlice = {
      ...hvac,
      terminals: { ...hvac.terminals, [terminal.id]: terminal },
      terminalOrder: [...hvac.terminalOrder, terminal.id],
    };
    const resplit = terminal.spaceId === undefined ? null : resplitRequirement(added, run.systemId, terminal.spaceId);
    const next = withDuctEntities(withHvac(doc, resplit === null ? added : resplit.hvac), run.id);
    return {
      document: next,
      summary: `Added ${params.type} ${terminal.id} (${params.designFlowM3s} m3/s) on ${run.id} ${atEnd ? 'at its end' : `as a side take-off at ${+atMm.toFixed(3)} mm`} in system ${run.systemId}${resplit === null ? '' : `; the airflow requirement of ${terminal.spaceId} is re-split over its ${terminalsOfSpace(getHvac(next), run.systemId, terminal.spaceId as string).length} terminal(s) (${resplit.sharesDropped ? 'share weights dropped: equal split' : 'flows re-derived'}); re-run size_ducts`}.`,
      affected: [
        ...new Set([
          terminal.id,
          run.id,
          ...(resplit === null ? [] : terminalsOfSpace(getHvac(next), run.systemId, terminal.spaceId as string).map((item) => item.id)),
          ...(own(getHvac(next).runs, run.id)?.entityIds ?? []),
        ]),
      ],
      data: { terminalId: terminal.id, atMm: terminal.atMm, systemId: run.systemId },
    };
  },
});
