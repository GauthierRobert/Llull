/**
 * Update from P&ID (S3P-INT-01, FR-S3P-27): what the P&ID says about each paired line and equipment that the 3D object does not yet say, as a list of planned
 * existing-command calls (`update_pipeline`, `update_equipment_parameters`) and the values that cannot be applied, each with the reason. Pairing is the one of `check_pid_3d`.
 * @invariant pure; the P&ID is read, never changed; values are converted to the units of the command (bar gauge, degrees C) only when the unit states what it is; a value that cannot be converted or has no command is reported, never guessed
 */

import { elementsOf } from '@aec/building/model';
import type { BuildingModel, EquipmentElement } from '@aec/building/types';
import type { PipeLine, PipingModel } from '@aec/plant/types';
import type { PidEquipment, PidItem, PidLine, PidModel, PidSegment, PidValue } from '../model';
import { equipmentOf } from './classMap';
import { itemAt, normaliser, text, type Labelled } from './common';
import { collectRuns } from './lines3d';
import { pairUp } from './pairing';

export const UPDATE_FIELDS = ['spec', 'lineNumber', 'insulation', 'designConditions', 'size'] as const;
export type UpdateField = (typeof UPDATE_FIELDS)[number];

export interface Change {
  readonly field: string;
  readonly from: string | number | null;
  readonly to: string | number;
}

export interface PlannedCall {
  readonly kind: 'line' | 'equipment';
  readonly tag: string;
  /** Id of the 3D object the call changes (line id / equipment element id). */
  readonly id: string;
  readonly command: 'update_pipeline' | 'update_equipment_parameters';
  readonly params: Record<string, unknown>;
  readonly changes: readonly Change[];
}

export interface Unapplied {
  readonly kind: 'line' | 'equipment';
  readonly tag: string;
  readonly field: string;
  readonly reason: string;
}

export interface UpdatePlan {
  readonly calls: readonly PlannedCall[];
  readonly unapplied: Unapplied[];
  readonly upToDate: number;
}

const PRESSURE_NAMES = ['DesignPressure', 'UpperLimitDesignPressure'];
const TEMPERATURE_NAMES = ['DesignTemperature', 'UpperLimitDesignTemperature'];
const INSULATION_NAMES = ['InsulationTypeAssignmentClass', 'InsulationType'];

interface Quantity {
  readonly value: number;
  readonly unit: string;
}

const NUMBER_UNIT = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*([A-Za-z°()\s]+?)\s*$/;

function quantityOf(value: PidValue | undefined): Quantity | undefined {
  if (value === undefined) return undefined;
  if (value.kind === 'quantity') return Number.isFinite(value.value) ? { value: value.value, unit: value.unit.trim() } : undefined;
  if (value.kind === 'enum') return undefined;
  const match = NUMBER_UNIT.exec(value.value);
  return match === null ? undefined : { value: Number(match[1]), unit: (match[2] as string).trim() };
}

const unitKey = (unit: string): string => unit.toLowerCase().replace(/[\s()]/g, '');

/** Gauge pressure in bar from a quantity whose unit says gauge (or any pressure unit when `assumeGauge`), else the reason. */
export function barGauge(quantity: Quantity, assumeGauge: boolean): number | string {
  const key = unitKey(quantity.unit);
  const table: Readonly<Record<string, number>> = {
    barg: 1,
    bar: 1,
    kpag: 0.01,
    kpa: 0.01,
    mpag: 10,
    mpa: 10,
    psig: 0.0689476,
    psi: 0.0689476,
  };
  if (!Object.hasOwn(table, key)) return `unit "${quantity.unit}" is not a pressure unit llull converts (barg, kPag, MPag, psig)`;
  if (!key.endsWith('g') && !assumeGauge)
    return `unit "${quantity.unit}" does not say gauge or absolute: use a barg / kPag / MPag / psig unit, or pass assumeGauge true`;
  return quantity.value * (table[key] as number);
}

/** Degrees C from a temperature quantity, else the reason. */
export function degreesC(quantity: Quantity): number | string {
  const key = unitKey(quantity.unit).replace('°', 'deg');
  if (['degc', 'c', 'celsius'].includes(key)) return quantity.value;
  if (['k', 'kelvin'].includes(key)) return quantity.value - 273.15;
  if (['degf', 'f', 'fahrenheit'].includes(key)) return ((quantity.value - 32) * 5) / 9;
  return `unit "${quantity.unit}" is not a temperature unit llull converts (degC, K, degF)`;
}

const close = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

const attributeOf = (items: readonly PidItem[], names: readonly string[]): PidValue | undefined => {
  for (const item of items) for (const name of names) if (Object.hasOwn(item.attributes, name)) return item.attributes[name];
  return undefined;
};

const segmentsOf = (pid: PidModel, line: PidLine): PidSegment[] =>
  line.segmentIds.flatMap((id) => {
    const item = itemAt(pid, id);
    return item?.kind === 'segment' ? [item] : [];
  });

interface Options {
  readonly fields: ReadonlySet<UpdateField>;
  readonly normaliseTags: boolean;
  readonly assumeGauge: boolean;
  readonly scope: 'all' | 'lines' | 'equipment';
}

/** The planned call for one paired line, plus what cannot be applied. */
function linePlan(pid: PidModel, line: PidLine, routed: PipeLine, options: Options, unapplied: Unapplied[]): PlannedCall | undefined {
  const tag = routed.lineNumber;
  const skip = (field: string, reason: string): void => void unapplied.push({ kind: 'line', tag, field, reason });
  const segments = segmentsOf(pid, line);
  const sources: PidItem[] = [line, ...segments];
  const params: Record<string, unknown> = { lineId: routed.id };
  const changes: Change[] = [];
  const norm = normaliser(options.normaliseTags);
  const wantedClass = text(line.pipingClass) ?? segments.map((segment) => text(segment.pipingClass)).find((value) => value !== undefined);
  if (options.fields.has('spec') && wantedClass !== undefined && norm(wantedClass) !== norm(routed.spec)) {
    params['spec'] = wantedClass;
    changes.push({ field: 'spec', from: routed.spec, to: wantedClass });
  }
  const wantedNumber = text(line.lineNumber);
  if (options.fields.has('lineNumber') && wantedNumber !== undefined && wantedNumber !== routed.lineNumber) {
    params['lineNumber'] = wantedNumber;
    changes.push({ field: 'lineNumber', from: routed.lineNumber, to: wantedNumber });
  }
  const insulation = attributeOf(sources, INSULATION_NAMES);
  const code = insulation === undefined ? undefined : text(insulation.kind === 'quantity' ? undefined : insulation.value);
  if (options.fields.has('insulation') && code !== undefined && code !== routed.insulation?.code) {
    params['insulation'] = { code, thickness: 'fromSpec' };
    changes.push({ field: 'insulation', from: routed.insulation?.code ?? null, to: code });
  }
  if (options.fields.has('designConditions')) {
    const pressure = quantityOf(attributeOf(sources, PRESSURE_NAMES));
    const temperature = quantityOf(attributeOf(sources, TEMPERATURE_NAMES));
    if (pressure !== undefined) {
      const bar = barGauge(pressure, options.assumeGauge);
      if (typeof bar === 'string') skip('designPressure', bar);
      else if (routed.designPressureBarG === undefined || !close(routed.designPressureBarG, bar)) {
        params['designPressureBarG'] = bar;
        changes.push({ field: 'designPressureBarG', from: routed.designPressureBarG ?? null, to: bar });
      }
    }
    if (temperature !== undefined) {
      const celsius = degreesC(temperature);
      if (typeof celsius === 'string') skip('designTemperature', celsius);
      else if (routed.designTempC === undefined || !close(routed.designTempC, celsius)) {
        params['designTempC'] = celsius;
        changes.push({ field: 'designTempC', from: routed.designTempC ?? null, to: celsius });
      }
    }
  }
  const wantedDn = line.dn ?? segments.map((segment) => segment.dn).find((value) => value !== undefined);
  if (options.fields.has('size') && wantedDn !== undefined && wantedDn !== routed.dn)
    skip(
      'size',
      `the P&ID says DN ${wantedDn}, the 3D line is DN ${routed.dn}: no command changes the size of a routed line; route it again with create_pipeline / route_pipe`,
    );
  return changes.length === 0 ? undefined : { kind: 'line', tag, id: routed.id, command: 'update_pipeline', params, changes };
}

const designOf = (element: EquipmentElement): { pressureBar: number | undefined; temperatureC: number | undefined } => {
  const design = element.plant?.design;
  const unit = design?.pressure?.unit;
  const factor = unit === 'MPa' ? 10 : unit === 'kPa' ? 0.01 : unit === 'psi' ? 0.0689476 : 1;
  return { pressureBar: design?.pressure === undefined ? undefined : design.pressure.value * factor, temperatureC: design?.temperatureC };
};

/** The planned call for one paired equipment (its own attributes, else the first sub-equipment's). */
function equipmentPlan(
  pid: PidModel,
  item: PidEquipment,
  element: EquipmentElement,
  options: Options,
  unapplied: Unapplied[],
): PlannedCall | undefined {
  const tag = element.mark;
  const skip = (field: string, reason: string): void => void unapplied.push({ kind: 'equipment', tag, field, reason });
  const subs = pid.itemOrder.flatMap((id) => {
    const candidate = itemAt(pid, id);
    return candidate?.kind === 'equipment' && candidate.parentId === item.id ? [candidate] : [];
  });
  const sources: PidItem[] = [item, ...subs];
  const pressure = quantityOf(attributeOf(sources, PRESSURE_NAMES));
  const temperature = quantityOf(attributeOf(sources, TEMPERATURE_NAMES));
  if (pressure === undefined && temperature === undefined) return undefined;
  if (element.plant?.template.kind !== 'vessel') {
    skip('designConditions', 'design data is stored on vessel equipment only (this equipment has no vessel template)');
    return undefined;
  }
  const current = designOf(element);
  const design: Record<string, unknown> = {};
  const changes: Change[] = [];
  if (pressure !== undefined) {
    const bar = barGauge(pressure, options.assumeGauge);
    if (typeof bar === 'string') skip('designPressure', bar);
    else if (current.pressureBar === undefined || !close(current.pressureBar, bar)) {
      design['pressure'] = { value: bar, unit: 'bar', source: 'P&ID' };
      changes.push({ field: 'designPressureBarG', from: current.pressureBar ?? null, to: bar });
    }
  }
  if (temperature !== undefined) {
    const celsius = degreesC(temperature);
    if (typeof celsius === 'string') skip('designTemperature', celsius);
    else if (current.temperatureC === undefined || !close(current.temperatureC, celsius)) {
      design['temperatureC'] = celsius;
      changes.push({ field: 'designTempC', from: current.temperatureC ?? null, to: celsius });
    }
  }
  if (changes.length === 0) return undefined;
  if (typeof design['pressure'] === 'object' && !((design['pressure'] as { value: number }).value > 0)) {
    skip('designPressure', 'design pressure must be > 0 (gauge)');
    return undefined;
  }
  return {
    kind: 'equipment',
    tag,
    id: element.id,
    command: 'update_equipment_parameters',
    params: { equipment: element.id, set: { design } },
    changes,
  };
}

/** The plan: paired routed lines and paired equipment, in P&ID tag order; `upToDate` counts pairs with nothing to apply. */
export function planUpdate(pid: PidModel, building: BuildingModel, piping: PipingModel, options: Options): UpdatePlan {
  const norm = normaliser(options.normaliseTags);
  const links = pid.links ?? {};
  const items = pid.itemOrder.flatMap((id) => itemAt(pid, id) ?? []);
  const calls: PlannedCall[] = [];
  const unapplied: Unapplied[] = [];
  let upToDate = 0;
  if (options.scope !== 'equipment') {
    const lines = items.filter((candidate): candidate is PidLine => candidate.kind === 'line');
    const pairing = pairUp(
      lines,
      collectRuns(building, piping, norm),
      (line) => (text(line.lineNumber) === undefined ? undefined : norm(line.lineNumber ?? '')),
      (run) => run.key,
      links,
    );
    for (const [line, run] of pairing.pairs) {
      const routed = run.ids.flatMap((id) => (Object.hasOwn(piping.lines, id) ? [piping.lines[id] as PipeLine] : []));
      if (routed.length === 0) {
        unapplied.push({
          kind: 'line',
          tag: run.label,
          field: '*',
          reason: 'the 3D line is a legacy add_pipe_run pipe: convert_pipe_run to a routed line first',
        });
        continue;
      }
      let any = false;
      for (const each of routed) {
        const call = linePlan(pid, line, each, options, unapplied);
        if (call !== undefined) {
          calls.push(call);
          any = true;
        }
      }
      if (!any) upToDate += 1;
    }
  }
  if (options.scope !== 'lines' && options.fields.has('designConditions')) {
    const equipment = items.filter(
      (candidate): candidate is PidEquipment => candidate.kind === 'equipment' && candidate.parentId === undefined,
    );
    const objects = elementsOf(building, 'equipment').map((element): Labelled => ({ ids: [element.id], label: element.mark }));
    const pairing = pairUp(
      equipment,
      objects,
      (candidate) => (text(candidate.tag) === undefined ? undefined : norm(candidate.tag ?? '')),
      (object) => (text(object.label) === undefined ? undefined : norm(object.label)),
      links,
    );
    for (const [item, object] of pairing.pairs) {
      const element = equipmentOf(building, object.ids[0] ?? '');
      if (element === undefined) continue;
      const call = equipmentPlan(pid, item, element, options, unapplied);
      if (call === undefined) upToDate += 1;
      else calls.push(call);
    }
  }
  return { calls, unapplied, upToDate };
}
