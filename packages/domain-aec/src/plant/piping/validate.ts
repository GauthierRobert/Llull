/** Value errors of a raw `plant.piping` record (persistence refuses a file whose errors are non-empty). */

import {
  exclusionProblem,
  INSULATION_CLASSES,
  MAX_EXCLUSION_THICKNESS_MM,
  type InsulationClass,
  type InsulationExclusion,
} from './insulationBounds';
import { MAX_MITRE_JOINTS, MAX_MITRE_RADIUS_MM, MIN_MITRE_JOINTS } from './mitreBounds';
import { MAX_TAP_ID_LENGTH, MAX_TAP_OFFSET_MM, MAX_TAP_STUB_MM, TAP_PURPOSES } from './tap/tapBounds';
import { appendAll } from '@lib/appendAll';
import { isRecord } from '@lib/isRecord';
import { bendingMachineSchema, machineProblem, MAX_BENDING_MACHINES } from './bendingMachineBounds';
import { templateProblem } from './lineNumber';
import { validSlope } from './slope';
import { isVec3 } from '@lib/vec3';
import { isPositiveNumber } from '@lib/isFiniteNumber';

/** Errors of a `Record<id, T>` + order list pair whose rows must carry their own id. */
function tableErrors(
  raw: Record<string, unknown>,
  table: string,
  orderKey: string,
  row: (id: string, value: Record<string, unknown>) => string[],
): string[] {
  const rows = raw[table];
  const order = raw[orderKey];
  if (!isRecord(rows)) return [`plant.piping.${table} must be an object`];
  if (!Array.isArray(order) || !order.every((id) => typeof id === 'string' && id in rows))
    return [`plant.piping.${orderKey} must list the ids of plant.piping.${table}`];
  if (order.length !== Object.keys(rows).length) return [`plant.piping.${orderKey} must list every id of plant.piping.${table} once`];
  return Object.entries(rows).flatMap(([id, value]) =>
    isRecord(value) && value['id'] === id ? row(id, value) : [`plant.piping.${table}.${id} must be an object with id "${id}"`],
  );
}

const isRef = (ref: unknown, branchAllowed: boolean): boolean =>
  isRecord(ref) &&
  ((ref['kind'] === 'tieIn' && typeof ref['id'] === 'string') ||
    (ref['kind'] === 'nozzle' && typeof ref['equipmentId'] === 'string' && typeof ref['nozzleId'] === 'string') ||
    (ref['kind'] === 'runEnd' && typeof ref['runId'] === 'string' && (ref['end'] === 'start' || ref['end'] === 'end')) ||
    (branchAllowed && ref['kind'] === 'branch' && typeof ref['runId'] === 'string' && typeof ref['branchId'] === 'string'));

/** A run end; only the start of a branch run may reference a branch point. */
const endErrors = (path: string, end: unknown, branchAllowed: boolean): string[] => {
  if (!isRecord(end) || !isVec3(end['point']) || (end['direction'] !== undefined && !isVec3(end['direction'])))
    return [`${path} needs a finite point`];
  if (
    end['cap'] !== undefined &&
    (end['cap'] !== true || end['ref'] !== undefined || end['blind'] !== undefined || end['spectacle'] !== undefined)
  )
    return [`${path}.cap must be true on an open end (an end with a port ref or another closure cannot be capped)`];
  if (end['blind'] !== undefined && (end['blind'] !== true || end['ref'] !== undefined || end['spectacle'] !== undefined))
    return [`${path}.blind must be true on an open end (an end with a port ref or another closure cannot take a blind flange)`];
  if (end['spectacle'] !== undefined && ((end['spectacle'] !== 'open' && end['spectacle'] !== 'closed') || end['ref'] !== undefined))
    return [`${path}.spectacle must be "open" or "closed" on an open end (an end with a port ref cannot take a spectacle blind)`];
  return end['ref'] === undefined || isRef(end['ref'], branchAllowed)
    ? []
    : [`${path}.ref must be a ${branchAllowed ? 'tieIn, nozzle, runEnd or branch' : 'tieIn, nozzle or runEnd'} reference`];
};

const entityIdErrors = (raw: Record<string, unknown>): string[] => {
  const ids = raw['entityIds'];
  const runs = isRecord(raw['runs']) ? raw['runs'] : {};
  if (!isRecord(ids)) return ['plant.piping.entityIds must be an object'];
  return Object.entries(ids).flatMap(([runId, list]) =>
    runId in runs && Array.isArray(list) && list.every((id) => typeof id === 'string')
      ? []
      : [`plant.piping.entityIds.${runId} must list entity ids of a run`],
  );
};

const isSlope = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value['value'] === 'number' &&
  (value['unit'] === 'percent' || value['unit'] === 'ratio' || value['unit'] === 'deg') &&
  typeof value['fall'] === 'boolean' &&
  validSlope({ value: value['value'], unit: value['unit'] });

const TRACING_TYPES = ['electric', 'steam', 'hot_water', 'thermal_fluid'];

/** Errors of the heat-tracing record of a line (V1). */
function tracingErrors(path: string, tracing: unknown): string[] {
  if (tracing === undefined) return [];
  const allowances = isRecord(tracing) ? tracing['allowances'] : undefined;
  const valid =
    isRecord(tracing) &&
    TRACING_TYPES.includes(String(tracing['type'])) &&
    typeof tracing['tracers'] === 'number' &&
    Number.isInteger(tracing['tracers']) &&
    tracing['tracers'] >= 1 &&
    (tracing['maintainTempC'] === undefined || typeof tracing['maintainTempC'] === 'number') &&
    (allowances === undefined ||
      (isRecord(allowances) &&
        ['valveM', 'flangeM', 'supportM'].every((key) => typeof allowances[key] === 'number' && (allowances[key] as number) >= 0)));
  return valid
    ? []
    : [
        `${path}.tracing must be { type: electric | steam | hot_water | thermal_fluid, tracers >= 1 (integer), maintainTempC?, allowances?: { valveM, flangeM, supportM >= 0 } }`,
      ];
}

/** True when `value` is absent or a valid exclusion rule list (the bounds `create_pipeline` enforces). */
function exclusionsValid(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  const rules: InsulationExclusion[] = [];
  for (const item of value as unknown[]) {
    if (
      !isRecord(item) ||
      typeof item['thicknessMm'] !== 'number' ||
      Object.keys(item).some((key) => key !== 'class' && key !== 'thicknessMm')
    )
      return false;
    if (!(INSULATION_CLASSES as readonly unknown[]).includes(item['class'])) return false;
    rules.push({ class: item['class'] as InsulationClass, thicknessMm: item['thicknessMm'] });
  }
  return exclusionProblem(rules) === null;
}

/** Errors of the M3 / V1 members of a line (declared slope, insulation record, heat tracing) and of the project settings. */
function lineErrors(id: string, line: Record<string, unknown>): string[] {
  const path = `plant.piping.lines.${id}`;
  const insulation = line['insulation'];
  const pin = line['specRevision'];
  return [
    ...(pin === undefined || (typeof pin === 'number' && Number.isSafeInteger(pin) && pin > 0)
      ? []
      : [`${path}.specRevision must be a positive integer (the pinned spec revision)`]),
    ...(line['slope'] === undefined || isSlope(line['slope'])
      ? []
      : [`${path}.slope must be { value > 0 (at most 45 degrees), unit, fall }`]),
    ...(insulation === undefined ||
    (isRecord(insulation) &&
      typeof insulation['code'] === 'string' &&
      isPositiveNumber(insulation['thicknessMm']) &&
      (insulation['source'] === 'spec' || insulation['source'] === 'explicit') &&
      (insulation['materialExplicit'] === undefined || typeof insulation['materialExplicit'] === 'boolean') &&
      exclusionsValid(insulation['exclusions']))
      ? []
      : [
          `${path}.insulation must be { code, thicknessMm > 0, source: "spec" | "explicit", materialExplicit?: boolean, exclusions?: [{ class, thicknessMm 0..${MAX_EXCLUSION_THICKNESS_MM} }] (one per class) }`,
        ]),
    ...tracingErrors(path, line['tracing']),
  ];
}

function settingsErrors(raw: Record<string, unknown>): string[] {
  const settings = raw['settings'];
  if (settings === undefined) return [];
  if (!isRecord(settings)) return ['plant.piping.settings must be an object'];
  const template = settings['lineNumberTemplate'];
  if (template === undefined) return [];
  const problem = typeof template === 'string' ? templateProblem(template) : 'must be a string';
  return problem === null ? [] : [`plant.piping.settings.lineNumberTemplate: ${problem}`];
}

/** The stored flat side of an eccentric reducer: a non-zero vector, and on no other component. */
const isFlatDirection = (value: unknown, type: unknown): boolean =>
  type === 'reducerEccentric' && isVec3(value) && value.some((v) => v !== 0);

/** Errors of a tie-in's `tap` record: the same bounds as add_pipe_tap (tap/tapBounds.ts). */
function tapErrors(path: string, raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!isRecord(raw)) return [`${path} must be { purpose, host, surface, stubMm }`];
  const errors: string[] = [];
  if (!(TAP_PURPOSES as readonly unknown[]).includes(raw['purpose'])) errors.push(`${path}.purpose must be ${TAP_PURPOSES.join(' | ')}`);
  if (!isVec3(raw['surface'])) errors.push(`${path}.surface must be a point [x, y, z]`);
  if (!(isPositiveNumber(raw['stubMm']) && (raw['stubMm'] as number) <= MAX_TAP_STUB_MM))
    errors.push(`${path}.stubMm must be > 0 and at most ${MAX_TAP_STUB_MM}`);
  const host = raw['host'];
  const idOk = (value: unknown): boolean => typeof value === 'string' && value.length > 0 && value.length <= MAX_TAP_ID_LENGTH;
  const offsetOk = (value: unknown): boolean =>
    value === undefined || (typeof value === 'number' && value >= 0 && value <= MAX_TAP_OFFSET_MM);
  const directionOk = (value: unknown): boolean => value === undefined || isVec3(value);
  const kind = isRecord(host) ? host['kind'] : undefined;
  const valid =
    isRecord(host) &&
    ((kind === 'part' &&
      idOk(host['runId']) &&
      Number.isInteger(host['leg']) &&
      (host['leg'] as number) >= 0 &&
      typeof host['distanceMm'] === 'number' &&
      offsetOk(host['distanceMm']) &&
      isVec3(host['axis']) &&
      directionOk(host['direction'])) ||
      (kind === 'nozzle' &&
        idOk(host['equipmentId']) &&
        idOk(host['nozzleId']) &&
        offsetOk(host['atMm']) &&
        directionOk(host['direction'])) ||
      (kind === 'shell' &&
        idOk(host['equipmentId']) &&
        typeof host['orientationDeg'] === 'number' &&
        Number.isFinite(host['orientationDeg']) &&
        (host['elevationMm'] === undefined) !== (host['stationMm'] === undefined) &&
        [host['elevationMm'], host['stationMm']].every(
          (value) => value === undefined || (typeof value === 'number' && Number.isFinite(value)),
        )));
  if (!valid)
    errors.push(
      `${path}.host must be a part { runId, leg, distanceMm, axis }, a nozzle { equipmentId, nozzleId } or a shell { equipmentId, orientationDeg, elevationMm | stationMm }`,
    );
  return errors;
}

/** Errors of a run's `mitre` record: the same bounds as route_pipe (mitreBounds.ts). */
function mitreErrors(path: string, raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!isRecord(raw)) return [`${path}.mitre must be { joints, radiusMm? }`];
  const errors: string[] = [];
  if (!Number.isInteger(raw['joints']) || (raw['joints'] as number) < MIN_MITRE_JOINTS || (raw['joints'] as number) > MAX_MITRE_JOINTS)
    errors.push(`${path}.mitre.joints must be an integer ${MIN_MITRE_JOINTS} to ${MAX_MITRE_JOINTS}`);
  if (raw['radiusMm'] !== undefined && !(isPositiveNumber(raw['radiusMm']) && (raw['radiusMm'] as number) <= MAX_MITRE_RADIUS_MM))
    errors.push(`${path}.mitre.radiusMm must be a positive radius (mm) of at most ${MAX_MITRE_RADIUS_MM}`);
  if (Object.keys(raw).some((key) => key !== 'joints' && key !== 'radiusMm')) errors.push(`${path}.mitre has unknown members`);
  return errors;
}

/** Errors of the M2 members of a run: its own size, the inline components and the branch points. */
function runSizeErrors(id: string, run: Record<string, unknown>, runs: Record<string, unknown>): string[] {
  const path = `plant.piping.runs.${id}`;
  const errors: string[] = [];
  if (run['dn'] !== undefined && !isPositiveNumber(run['dn'])) errors.push(`${path}.dn must be a positive size`);
  if (run['bendRadiusMm'] !== undefined && !isPositiveNumber(run['bendRadiusMm']))
    errors.push(`${path}.bendRadiusMm must be a positive radius (mm)`);
  appendAll(errors, mitreErrors(path, run['mitre']));
  const inline = run['inline'];
  if (inline !== undefined && !Array.isArray(inline)) errors.push(`${path}.inline must be a list`);
  else
    (inline ?? []).forEach((item: unknown, index: number) => {
      const ok =
        isRecord(item) &&
        typeof item['id'] === 'string' &&
        typeof item['type'] === 'string' &&
        Number.isInteger(item['leg']) &&
        isPositiveNumber(item['centreDistance']) &&
        (item['dn2'] === undefined || isPositiveNumber(item['dn2'])) &&
        (item['stemDirection'] === undefined || isVec3(item['stemDirection'])) &&
        (item['flatDirection'] === undefined || isFlatDirection(item['flatDirection'], item['type'])) &&
        (item['lengthMm'] === undefined || (item['type'] === 'instrument' && isPositiveNumber(item['lengthMm']))) &&
        (item['endType'] === undefined || (item['type'] === 'instrument' && (item['endType'] === 'FL' || item['endType'] === 'BW'))) &&
        (item['state'] === undefined || (item['type'] === 'spectacleBlind' && (item['state'] === 'open' || item['state'] === 'closed')));
      if (!ok)
        errors.push(
          `${path}.inline.${index} needs an id, a type, an integer leg and a positive centreDistance (a flatDirection only on a reducerEccentric, non-zero; lengthMm and endType FL | BW only on an instrument, state open | closed only on a spectacleBlind)`,
        );
    });
  const slopes = run['legSlopes'];
  const pis = run['pis'];
  if (
    slopes !== undefined &&
    (!Array.isArray(slopes) ||
      !slopes.every((slope: unknown) => slope === null || isSlope(slope)) ||
      (Array.isArray(pis) && slopes.length !== pis.length + 1))
  )
    errors.push(`${path}.legSlopes must list one slope or null per leg (pis + 1 entries)`);
  const branches = run['branches'];
  if (branches !== undefined && !Array.isArray(branches)) errors.push(`${path}.branches must be a list`);
  else
    (branches ?? []).forEach((item: unknown, index: number) => {
      const ok =
        isRecord(item) &&
        typeof item['id'] === 'string' &&
        Number.isInteger(item['leg']) &&
        isPositiveNumber(item['distance']) &&
        typeof item['branchRunId'] === 'string' &&
        item['branchRunId'] in runs;
      if (!ok) errors.push(`${path}.branches.${index} needs an id, an integer leg, a positive distance and the id of a run`);
    });
  return errors;
}

/** A run that hangs on a branch of itself, directly or through other branch runs, can never be derived. */
function cycleErrors(raw: Record<string, unknown>): string[] {
  const runs = isRecord(raw['runs']) ? raw['runs'] : {};
  const headerOf = (id: string): string | undefined => {
    const run = runs[id];
    const ref = isRecord(run) && isRecord(run['start']) && isRecord(run['start']['ref']) ? run['start']['ref'] : undefined;
    return ref?.['kind'] === 'branch' && typeof ref['runId'] === 'string' ? ref['runId'] : undefined;
  };
  return Object.keys(runs).flatMap((id) => {
    const seen = new Set<string>([id]);
    for (let next = headerOf(id); next !== undefined; next = headerOf(next)) {
      if (next === id) return [`plant.piping.runs.${id} hangs on a branch of itself (branch cycle)`];
      if (seen.has(next)) return [];
      seen.add(next);
    }
    return [];
  });
}

/** A run end that another run continues from (`runEnd` ref) must not carry a cap. */
function cappedEndRefErrors(runs: unknown): string[] {
  if (!isRecord(runs)) return [];
  return Object.entries(runs).flatMap(([id, run]) =>
    (['start', 'end'] as const).flatMap((side) => {
      const end = isRecord(run) ? run[side] : undefined;
      const ref = isRecord(end) ? end['ref'] : undefined;
      if (!isRecord(ref) || ref['kind'] !== 'runEnd' || typeof ref['runId'] !== 'string') return [];
      const target = runs[ref['runId']];
      const targetEnd = isRecord(target) ? target[String(ref['end'])] : undefined;
      return isRecord(targetEnd) &&
        (targetEnd['cap'] !== undefined || targetEnd['blind'] !== undefined || targetEnd['spectacle'] !== undefined)
        ? [
            `plant.piping.runs.${id}.${side}.ref continues from the ${targetEnd['spectacle'] !== undefined ? 'spectacle-blinded' : targetEnd['blind'] === undefined ? 'capped' : 'blind-flanged'} end ${ref['runId']}:${String(ref['end'])}`,
          ]
        : [];
    }),
  );
}

/** Errors of the spec break of a run (`spec`, `specRevision`): a non-empty spec id, a positive integer pin, a pin only with a spec. */
function runSpecErrors(id: string, run: Record<string, unknown>): string[] {
  const path = `plant.piping.runs.${id}`;
  const [spec, pin] = [run['spec'], run['specRevision']];
  return [
    ...(spec === undefined || (typeof spec === 'string' && spec.length > 0) ? [] : [`${path}.spec must be a spec id`]),
    ...(pin === undefined || (spec !== undefined && typeof pin === 'number' && Number.isSafeInteger(pin) && pin > 0)
      ? []
      : [`${path}.specRevision must be a positive integer and needs a spec`]),
  ];
}

/** Errors of the bending-machine list: the bounds `set_bending_machines` enforces (schema, ordered ranges, unique ids, at most MAX_BENDING_MACHINES). */
function machineErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_BENDING_MACHINES)
    return [`plant.piping.bendingMachines must be a list of at most ${MAX_BENDING_MACHINES} machines`];
  const seen = new Set<string>();
  return raw.flatMap((item: unknown, index: number) => {
    const parsed = bendingMachineSchema.safeParse(item);
    if (!parsed.success)
      return [`plant.piping.bendingMachines.${index} is not a valid bending machine (${parsed.error.issues[0]?.path.join('.') ?? ''})`];
    const problem = machineProblem(parsed.data);
    const duplicate = seen.has(parsed.data.id);
    seen.add(parsed.data.id);
    return [
      ...(problem === null ? [] : [`plant.piping.bendingMachines.${index}: ${problem}`]),
      ...(duplicate ? [`plant.piping.bendingMachines.${index}: duplicate id ${parsed.data.id}`] : []),
    ];
  });
}

export function pipingErrors(raw: unknown): string[] {
  if (!isRecord(raw)) return ['plant.piping must be an object'];
  const lines = isRecord(raw['lines']) ? raw['lines'] : {};
  return [
    ...tableErrors(raw, 'tieIns', 'tieInOrder', (id, tieIn) => {
      const port = tieIn['port'];
      return typeof tieIn['tag'] === 'string' &&
        isRecord(port) &&
        isVec3(port['position']) &&
        isVec3(port['direction']) &&
        typeof port['dn'] === 'number'
        ? tapErrors(`plant.piping.tieIns.${id}.tap`, tieIn['tap'])
        : [`plant.piping.tieIns.${id} needs a tag and a port with position, direction and dn`];
    }),
    ...tableErrors(raw, 'lines', 'lineOrder', (id, line) =>
      typeof line['lineNumber'] === 'string' && typeof line['spec'] === 'string' && typeof line['dn'] === 'number' && line['dn'] > 0
        ? lineErrors(id, line)
        : [`plant.piping.lines.${id} needs a lineNumber, a spec and a positive dn`],
    ),
    ...settingsErrors(raw),
    ...(raw['specPinning'] === undefined || raw['specPinning'] === 1 ? [] : ['plant.piping.specPinning must be 1']),
    ...machineErrors(raw['bendingMachines']),
    ...cappedEndRefErrors(raw['runs']),
    ...tableErrors(raw, 'runs', 'runOrder', (id, run) => [
      ...(typeof run['lineId'] === 'string' && run['lineId'] in lines ? [] : [`plant.piping.runs.${id}.lineId must name a line`]),
      ...endErrors(`plant.piping.runs.${id}.start`, run['start'], true),
      ...endErrors(`plant.piping.runs.${id}.end`, run['end'], false),
      ...runSizeErrors(id, run, isRecord(raw['runs']) ? raw['runs'] : {}),
      ...(run['broken'] === undefined ||
      (isRecord(run['broken']) && typeof run['broken']['code'] === 'string' && typeof run['broken']['reason'] === 'string')
        ? []
        : [`plant.piping.runs.${id}.broken must be { code, reason }`]),
      ...runSpecErrors(id, run),
      ...(Array.isArray(run['pis']) && run['pis'].every(isVec3) ? [] : [`plant.piping.runs.${id}.pis must be [x, y, z] points`]),
    ]),
    ...entityIdErrors(raw),
    ...cycleErrors(raw),
  ];
}
