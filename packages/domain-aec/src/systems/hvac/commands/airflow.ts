/** `hvac_airflow_from_spaces` (HVC §4, FR-HVC-05, TR-HVC-07 / 11): design airflow per space from its geometry and explicit rates, optionally assigned to the terminals that serve it. */

import { own } from '../../shared/own';
import { defineCommand, z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { report } from '@core/commands/noop';
import { refuse } from '../codes';
import { requirementId, terminalFlows, terminalsOfSpace, withRequirement } from '../airflow/assign';
import { airflowOf, requiredRates, type AirflowRates } from '../airflow/bases';
import { spaceQuantities, type SpaceQuantities } from '../airflow/spaceQuantities';
import { airProperties } from '../flow/air';
import { AIRFLOW_BASES, SHARE_WEIGHT_MAX, SHARE_WEIGHT_MIN, getHvac, withHvac, type AirflowBasis, type AirflowRequirement } from '../model';

const BASES_TEXT =
  'basis "air_changes" (ach: Q = V n / 3600), "ashrae_62_1" (people or peopleDensityPerM2, rpLsPerPerson, raLsPerM2, zoneEffectiveness: Vbz = Rp Pz + Ra Az, Voz = Vbz / Ez), ' +
  '"en_16798_1" (people or peopleDensityPerM2, qpLsPerPerson, qbLsPerM2: q = n qp + A qB), "sensible_load" (loadW, deltaTK, needs systemId for the air density: Q = P / (rho cp dT)), ' +
  '"it_load" (loadW, deltaTK: data-centre rule cfm = 3.16 W / dT[degF] at standard air)';

const rateParams = {
  ach: z.number().describe('air_changes: air changes per hour (rule-set / project value).').optional(),
  people: z
    .number()
    .describe('ashrae_62_1 / en_16798_1: occupants Pz of every listed space (peopleBySpace overrides per space).')
    .optional(),
  peopleDensityPerM2: z
    .number()
    .describe('Occupants per m2 of floor area, used where neither people nor peopleBySpace gives the count.')
    .optional(),
  peopleBySpace: z
    .record(z.string(), z.number())
    .describe('Occupants per space (key = the reference in spaces, the space id or its name).')
    .optional(),
  rpLsPerPerson: z.number().describe('ashrae_62_1: people outdoor air rate Rp, L/s per person.').optional(),
  raLsPerM2: z.number().describe('ashrae_62_1: area outdoor air rate Ra, L/s per m2.').optional(),
  zoneEffectiveness: z.number().describe('ashrae_62_1: zone air distribution effectiveness Ez (> 0).').optional(),
  qpLsPerPerson: z.number().describe('en_16798_1: ventilation for people qp, L/s per person.').optional(),
  qbLsPerM2: z.number().describe('en_16798_1: ventilation for the building qB, L/s per m2.').optional(),
  loadW: z
    .number()
    .describe('sensible_load / it_load: heat load P of every listed space, W (loadWBySpace overrides per space).')
    .optional(),
  loadWBySpace: z
    .record(z.string(), z.number())
    .describe('Load per space, W (key = the reference in spaces, the space id or its name).')
    .optional(),
  deltaTK: z.number().describe('sensible_load / it_load: supply to room air temperature difference, K (> 0).').optional(),
  specificHeatJPerKgK: z.number().describe('sensible_load: specific heat of air, J/(kg K); default the physical constant 1006.').optional(),
};

type Params = {
  basis: AirflowBasis;
  spaces: string[];
  systemId?: string | undefined;
  assign?: boolean | undefined;
  shares?: Record<string, number> | undefined;
  roomHeightMm?: number | undefined;
} & { [K in keyof typeof rateParams]?: z.infer<(typeof rateParams)[K]> };

interface Row {
  readonly quantities: SpaceQuantities;
  readonly reference: string;
  readonly flowM3s: number;
  readonly values: Record<string, number>;
  readonly inputs: Record<string, number>;
}

const perSpace = (record: Record<string, number> | undefined, reference: string, quantities: SpaceQuantities): number | undefined =>
  record?.[reference] ?? record?.[quantities.id] ?? record?.[quantities.name];

/** The rates of one space: the shared params with the per-space overrides and the density-derived occupant count. */
function ratesFor(params: Params, reference: string, quantities: SpaceQuantities): AirflowRates {
  const people =
    perSpace(params.peopleBySpace, reference, quantities) ??
    params.people ??
    (params.peopleDensityPerM2 === undefined ? undefined : params.peopleDensityPerM2 * quantities.areaM2);
  return {
    ach: params.ach,
    people,
    rpLsPerPerson: params.rpLsPerPerson,
    raLsPerM2: params.raLsPerM2,
    zoneEffectiveness: params.zoneEffectiveness,
    qpLsPerPerson: params.qpLsPerPerson,
    qbLsPerM2: params.qbLsPerM2,
    loadW: perSpace(params.loadWBySpace, reference, quantities) ?? params.loadW,
    deltaTK: params.deltaTK,
    specificHeatJPerKgK: params.specificHeatJPerKgK,
  };
}

const definedNumbers = (rates: AirflowRates): Record<string, number> =>
  Object.fromEntries(Object.entries(rates).filter((entry): entry is [string, number] => entry[1] !== undefined));

/** The inputs a requirement stores: a head count that came from a density is stored as the density (re-derived from the measured area). */
function storedInputs(params: Params, reference: string, quantities: SpaceQuantities, rates: AirflowRates): Record<string, number> {
  const numbers = definedNumbers(rates);
  const fromDensity =
    perSpace(params.peopleBySpace, reference, quantities) === undefined &&
    params.people === undefined &&
    params.peopleDensityPerM2 !== undefined;
  if (!fromDensity) return numbers;
  const { people, ...rest } = numbers;
  void people;
  return { ...rest, peopleDensityPerM2: params.peopleDensityPerM2 as number };
}

/** Rows of every listed space, or the refusal text with its code. */
function computeRows(doc: CadDocument, params: Params, density: number | null): Row[] | { code: string; reason: string; ids: string[] } {
  const rows: Row[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const reference of params.spaces) {
    const quantities = spaceQuantities(doc, reference, params.roomHeightMm);
    if (typeof quantities === 'string') {
      problems.push(quantities);
      continue;
    }
    if (seen.has(quantities.id)) continue;
    seen.add(quantities.id);
    const rates = ratesFor(params, reference, quantities);
    const outcome = airflowOf(params.basis, rates, quantities, density);
    if (!outcome.ok) {
      problems.push(
        `${quantities.id}: ${outcome.missing.length > 0 ? `missing ${outcome.missing.join(', ')}` : ''}${outcome.invalid.length > 0 ? `${outcome.missing.length > 0 ? '; ' : ''}invalid ${outcome.invalid.join(', ')}` : ''}`,
      );
      continue;
    }
    rows.push({
      quantities,
      reference,
      flowM3s: outcome.flowM3s,
      values: { ...outcome.values },
      inputs: {
        ...storedInputs(params, reference, quantities, rates),
        ...(params.roomHeightMm === undefined ? {} : { roomHeightMm: params.roomHeightMm }),
      },
    });
  }
  if (problems.length === 0) return rows;
  const missing = problems.some(
    (problem) => problem.includes('missing') || problem.startsWith('no space') || problem.includes('no positive'),
  );
  return { code: missing ? 'HVC_SPACE_DATA_MISSING' : 'HVC_AIRFLOW_INVALID', reason: problems.join(' | '), ids: params.spaces };
}

function assignRows(doc: CadDocument, params: Params, rows: readonly Row[], systemId: string): CommandResult | CadDocument {
  let hvac = getHvac(doc);
  const fail = (reason: string, ids: readonly string[]): CommandResult =>
    refuse(doc, 'hvac_airflow_from_spaces', 'HVC_AIRFLOW_INVALID', reason, ids, ['shares']);
  const listed = new Set(rows.flatMap((row) => terminalsOfSpace(hvac, systemId, row.quantities.id).map((terminal) => terminal.id)));
  const stray = Object.keys(params.shares ?? {}).filter((id) => !listed.has(id));
  if (stray.length > 0)
    return fail(`shares names terminal(s) ${stray.join(', ')} that do not serve the listed spaces in ${systemId}`, stray);
  for (const row of rows) {
    const mine = terminalsOfSpace(hvac, systemId, row.quantities.id).map((terminal) => terminal.id);
    const weights = Object.fromEntries(
      mine.flatMap((id) => (params.shares?.[id] === undefined ? [] : [[id, params.shares[id] as number]])),
    );
    if (Object.keys(weights).length > 0 && Object.keys(weights).length !== mine.length)
      return fail(`shares must list every terminal of ${row.quantities.id} (${mine.join(', ')})`, mine);
    const stored = withRequirement(hvac, {
      id: requirementId(systemId, row.quantities.id),
      systemId,
      spaceId: row.quantities.id,
      basis: params.basis,
      values: row.inputs,
      areaM2: row.quantities.areaM2,
      volumeM3: row.quantities.volumeM3,
      flowM3s: row.flowM3s,
      ...(Object.keys(weights).length === 0 ? {} : { shares: weights }),
    });
    const bad = mine.filter(
      (id) =>
        !(
          stored.terminals[id]?.designFlowM3s !== undefined &&
          stored.terminals[id].designFlowM3s > 0 &&
          Number.isFinite(stored.terminals[id].designFlowM3s)
        ),
    );
    if (bad.length > 0) return fail(`the split gives no positive finite flow to ${bad.join(', ')}`, bad);
    hvac = stored;
  }
  return withHvac(doc, hvac);
}

const round = (value: number, digits = 4): number => Number(value.toFixed(digits));

/**
 * @affects with assign: systems.hvac.requirements[<systemId>/<spaceId>] and the designFlowM3s of the system terminals serving each space
 * @invariant flows follow the basis formula on measured area / volume and EXPLICIT rates (no literal defaults); each result carries the basis and the values used; assigned requirements are re-derived when the space geometry changes (reconcile) and on replay; without assign the document is unchanged
 * @failure no mm document -> HVC_UNITS_UNSUPPORTED; unknown space / room, no volume, missing basis input -> HVC_SPACE_DATA_MISSING; out-of-range rate, assign without systemId, shares not covering the terminals -> HVC_AIRFLOW_INVALID; unknown system -> HVC_SYSTEM_UNKNOWN
 */
export const hvacAirflowFromSpaces = defineCommand({
  name: 'hvac_airflow_from_spaces',
  description:
    'Design airflow of spaces (spaces of define_space or rooms of add_room, by id / name / room mark) from their area and volume and EXPLICIT rates; nothing is defaulted. ' +
    `${BASES_TEXT}. Room height = the level height unless roomHeightMm is given. data = { basis, totalM3s, spaces: [{ id, name, source, areaM2, volumeM3, flowM3s, flowLs, values (every value used), terminals? }] }. ` +
    'With assign: true (needs systemId) the flow of each space is stored as the requirement systemId/spaceId and split over the terminals of that system whose spaceId is the space (add_air_terminal spaceId), equally or by shares { terminalId: weight } (all terminals of the space); the flows are re-derived when the space geometry changes or a terminal joins the space (stale shares then fall back to an equal split). Then run size_ducts. Without assign nothing changes.',
  params: z.object({
    basis: z.enum(AIRFLOW_BASES).describe('Airflow basis (see the description).'),
    spaces: z.array(z.string()).min(1).describe('Spaces / rooms: space id or unique name, room element id, name or mark.'),
    systemId: z.string().describe('Air system: its air density (sensible_load) and the terminals flows are assigned to.').optional(),
    assign: z
      .boolean()
      .describe('Store the requirements and set the design flow of the terminals serving each space (needs systemId). Default false.')
      .optional(),
    shares: z
      .record(z.string(), z.number())
      .describe('Terminal weights { terminalId: weight in 1e-6..1e6 } of the flow split (default equal shares).')
      .optional(),
    roomHeightMm: z.number().describe('Height of building rooms, mm (default the level height).').optional(),
    ...rateParams,
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, reason: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refuse(doc, 'hvac_airflow_from_spaces', code, reason, ids, paths);
    if (doc.units !== 'mm') return fail('HVC_UNITS_UNSUPPORTED', 'the document is not in mm');
    const hvac = getHvac(doc);
    const system = params.systemId === undefined ? undefined : own(hvac.systems, params.systemId);
    if (params.systemId !== undefined && system === undefined)
      return fail('HVC_SYSTEM_UNKNOWN', `no HVAC system ${params.systemId}`, [params.systemId], ['systemId']);
    if (params.assign === true && params.systemId === undefined)
      return fail('HVC_AIRFLOW_INVALID', 'assign needs a systemId', [], ['assign']);
    if (Object.values(params.shares ?? {}).some((weight) => !(weight >= SHARE_WEIGHT_MIN && weight <= SHARE_WEIGHT_MAX)))
      return fail('HVC_AIRFLOW_INVALID', `every share weight must be in ${SHARE_WEIGHT_MIN}..${SHARE_WEIGHT_MAX}`, [], ['shares']);
    if (params.basis === 'sensible_load' && system === undefined)
      return fail(
        'HVC_SPACE_DATA_MISSING',
        `sensible_load needs systemId (air density); also give ${requiredRates('sensible_load').join(', ')}`,
        [],
        ['systemId'],
      );
    const rows = computeRows(doc, params, system === undefined ? null : airProperties(system.air).densityKgM3);
    if (!Array.isArray(rows)) return fail(rows.code, rows.reason, rows.ids, ['spaces']);
    const assigned = params.assign === true && params.systemId !== undefined ? assignRows(doc, params, rows, params.systemId) : doc;
    if ('summary' in assigned) return assigned;
    const next = assigned;
    const after = getHvac(next);
    const total = rows.reduce((sum, row) => sum + row.flowM3s, 0);
    const data = {
      basis: params.basis,
      systemId: params.systemId ?? null,
      assigned: params.assign === true,
      totalM3s: total,
      spaces: rows.map((row) => ({
        id: row.quantities.id,
        name: row.quantities.name,
        source: row.quantities.source,
        areaM2: row.quantities.areaM2,
        volumeM3: row.quantities.volumeM3,
        flowM3s: row.flowM3s,
        flowLs: row.flowM3s * 1000,
        values: row.values,
        ...(params.assign === true && params.systemId !== undefined
          ? {
              terminals: Object.entries(
                terminalFlows(
                  own(after.requirements ?? {}, requirementId(params.systemId, row.quantities.id)) as AirflowRequirement,
                  terminalsOfSpace(after, params.systemId, row.quantities.id),
                ),
              ).map(([id, flowM3s]) => ({ id, flowM3s })),
            }
          : {}),
      })),
    };
    const text = `${rows.length} space(s) by ${params.basis}: ${rows.map((row) => `${row.quantities.id} ${round(row.flowM3s * 1000, 2)} L/s`).join('; ')}; total ${round(total)} m3/s`;
    if (params.assign !== true) return report(doc, `hvac_airflow_from_spaces: ${text} (not assigned).`, data);
    const touched = rows.flatMap((row) =>
      terminalsOfSpace(after, params.systemId as string, row.quantities.id).map((terminal) => terminal.id),
    );
    return {
      document: next,
      summary: `hvac_airflow_from_spaces: ${text}; assigned to ${touched.length} terminal(s) of ${params.systemId}${touched.length === 0 ? ' (none serves these spaces: add_air_terminal with spaceId)' : ''}; re-run size_ducts.`,
      affected: [...rows.map((row) => requirementId(params.systemId as string, row.quantities.id)), ...touched],
      data,
    };
  },
});
