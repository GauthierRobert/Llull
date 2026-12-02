/** `place_trapeze` (S3P-HSP-05, FR-SVC-09 / 11, TR-SVC-05): one support carrying several pipe runs on a catalogue strut, hung on two rods or standing on two posts. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { nextFreeId, nextId } from '@lib/id';
import { proposeTag } from '../naming/rules';
import { collectSteelBars } from '../../industrial/steelDesign/steelMemberBars';
import { CARRIER_KINDS, kindOf } from './carriers';
import { refuse } from './codes';
import { withSupportEntities } from './entities';
import { tributarySpans, type LoadOptions } from './loads';
import { MAX_TRAPEZE_LOADS, MOUNTINGS, getSupports, withSupports, type PlacedTrapeze, type TrapezeService } from './model';
import { referenceSchema } from './reference';
import { resolveTrapeze, catalogRows } from './resolveTrapeze';
import { analyseTrapeze, trapezeRow } from './trapezeAnalysis';

const contentsSchema = z
  .union([z.enum(['empty', 'water']), z.object({ densityKgM3: z.number().describe('Contents density, kg/m3.') })])
  .describe('Pipe contents for the preliminary analysis: "empty", "water" (default, the hydrotest weight) or { densityKgM3 }.');

/**
 * @affects systems.supports.trapezes[new id] + its derived read-only body
 * @invariant strut axis, service stations, strut level, rod / post lengths and the chosen rods are re-derived from the runs, the strut row and the steel / reference whenever they change; the strut weight adds to the rod tensions only
 * @failure non-mm document -> HSP_UNITS_UNSUPPORTED; unknown run (of its kind), pipe or position -> HSP_LINE_UNKNOWN; unsized duct -> HSP_TRAPEZE_GEOMETRY; kgPerM on a non-tray -> HSP_POSITION_INVALID; no strut row -> HSP_TRAPEZE_STRUT; services not horizontal, parallel and apart -> HSP_TRAPEZE_GEOMETRY; a service or load outside the span -> HSP_TRAPEZE_SPAN; memberId with reference -> HSP_REFERENCE_INVALID; no steel -> HSP_NO_STEEL; reference unknown / wrong side -> HSP_REFERENCE_UNKNOWN / HSP_REFERENCE_SIDE
 */
/** "2 pipes, 1 duct, 1 tray" (kinds with no service are left out). */
function serviceCounts(services: ReadonlyArray<Pick<TrapezeService, 'kind'>>): string {
  return CARRIER_KINDS.flatMap((kind) => {
    const count = services.filter((service) => kindOf(service) === kind).length;
    return count === 0 ? [] : [`${count} ${kind}${count === 1 ? '' : 's'}`];
  }).join(', ');
}

export const placeTrapeze = defineCommand({
  name: 'place_trapeze',
  description:
    'Place a trapeze: ONE support carrying SEVERAL services (pipes, HVAC ducts, electrical trays) on a catalogue strut (import_support_catalog row of type `strut` with sectionModulusMm3, inertiaMm4, elasticModulusMpa, allowableStressMpa and / or allowableMomentNm, weightKgPerM, heightMm). ' +
    'services[] = what it carries { kind (pipe default | duct = an HVAC duct run, sized | tray = an electrical containment run), runId (a run id of that kind), alongMm (distance from the run start; for the 2nd+ service a hint: the strut crosses the pipe where its axis meets it), loadN? (a recorded load replacing the derived weight: pipe tributary weight, duct sheet + insulation, tray kgPerM + cables), kgPerM? (tray only: its own kg/m, the electrical model has none) }; ' +
    'the strut is horizontal across the first service, its top under the lowest pipe surface, spanMm between the two rods (mounting "hung", from steel above or a reference) or posts ("posted", standing on steel / a reference below). ' +
    'Services are centred on the span unless firstOffsetMm gives the distance from the left rod to the first service (the one lowest along the strut axis); pointLoads[] = { positionMm from the left rod, loadN, label? } carry ducts, trays or equipment not modelled as pipes. ' +
    'memberId or reference (elevation / plane / level / slab, see place_supports) names the structure; else the nearest member in reach. Rods are the smallest connectorType (default rod / post) row that carries the tension within its maxPipeDn size limit, or connectorDiameter fixes one; structureType (e.g. beam_clamp) shortens them. ' +
    'Analysis: simply supported beam with point loads (reactions, M max, stress = M / S, deflection by superposition, rod tensions incl. half the strut weight). data.trapeze = { id, mark, services[{ xMm }], rods[{ lengthMm, tensionN, diameter, utilisation }], reactionLeftN, reactionRightN, momentNm, stressMpa, strutUtilisation, spanOverDeflection, utilisation, governing }. Next: check_supports, support_loads, support_bom, export_support_drawing.',
  params: z.object({
    strut: z
      .string()
      .min(1)
      .describe('Catalogue component type of the strut (a row with its section properties), e.g. "P1000", "MQ-41-L".'),
    spanMm: z.number().describe('Distance between the two rods / posts along the strut, mm (> 0).'),
    services: z
      .array(
        z.object({
          kind: z
            .enum(CARRIER_KINDS)
            .describe(
              'What the run is: "pipe" (default, a piping run), "duct" (an HVAC duct run, must be sized) or "tray" (an electrical containment run).',
            )
            .optional(),
          runId: z
            .string()
            .describe('Run id of the service: a pipe run, a duct run (systems/hvac) or a containment run (systems/electrical) by `kind`.'),
          alongMm: z.number().describe('Distance from the run start along its centreline, mm (on a horizontal leg).'),
          loadN: z
            .number()
            .describe(
              'Recorded load of this service on the trapeze, N (default: derived weight: pipe tributary weight, duct sheet + insulation, tray kgPerM + cables).',
            )
            .optional(),
          kgPerM: z
            .number()
            .describe(
              'Tray only: its own mass per metre, kg/m (the electrical model has no tray mass; cables add their kgPerM). Without it, and without loadN, a tray load is unknown.',
            )
            .optional(),
        }),
      )
      .max(MAX_TRAPEZE_LOADS)
      .describe(
        `The services the trapeze carries (pipes, ducts, trays; at least one); all on horizontal legs, parallel; the first one fixes the strut axis. At most ${MAX_TRAPEZE_LOADS} services + pointLoads together.`,
      ),
    mounting: z
      .enum(MOUNTINGS)
      .describe('"hung" (rods from the structure above, default) or "posted" (posts on the structure below).')
      .optional(),
    pointLoads: z
      .array(
        z.object({
          positionMm: z.number().describe('Distance from the left rod along the strut, mm.'),
          loadN: z.number().describe('Downward load, N (>= 0).'),
          label: z.string().describe('What it is (duct, tray ...).').optional(),
        }),
      )
      .max(MAX_TRAPEZE_LOADS)
      .describe('Other loads on the strut (ducts, trays, equipment) as recorded point loads.')
      .optional(),
    firstOffsetMm: z
      .number()
      .describe('Distance from the left rod to the first service along the strut, mm (default: services centred).')
      .optional(),
    overhangMm: z
      .number()
      .min(0)
      .describe(
        'Strut length beyond each rod / post, mm (default 0: the strut is cut to the span). The overhang carries no load; it lengthens the BOM cut length, body and drawing.',
      )
      .optional(),
    connectorType: z.string().describe('Catalogue type of the rods / posts (default "rod" hung, "post" posted).').optional(),
    connectorDiameter: z
      .string()
      .describe('Fix the rod / post diameter (as in the catalogue row); default: the smallest row that carries the load.')
      .optional(),
    structureType: z
      .string()
      .describe(
        'Catalogue type of the part joining a rod / post to the structure (beam_clamp ...): its heightMm shortens the rod, its rating is checked.',
      )
      .optional(),
    memberId: z.string().describe('Steel member (id or mark) both rods / posts bear on, instead of the nearest in reach.').optional(),
    reference: referenceSchema.optional(),
    contents: contentsSchema.optional(),
    insulationDensityKgM3: z.number().describe('Insulation density, kg/m3 (insulated lines).').optional(),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, reason: string, paths: string[] = []): CommandResult =>
      refuse(doc, 'place_trapeze', code, reason, [], paths);
    if (doc.units !== 'mm') return fail('HSP_UNITS_UNSUPPORTED', 'the document is not in mm');
    if (!(params.spanMm > 0)) return fail('HSP_TRAPEZE_SPAN', 'spanMm must be > 0', ['spanMm']);
    if (params.services.length === 0) return fail('HSP_TRAPEZE_GEOMETRY', 'a trapeze carries at least one service', ['services']);
    if (params.services.length + (params.pointLoads ?? []).length > MAX_TRAPEZE_LOADS)
      return fail('HSP_TRAPEZE_GEOMETRY', `services + pointLoads exceed ${MAX_TRAPEZE_LOADS}`, ['services']);
    const stray = params.services.findIndex(
      (service) => service.kgPerM !== undefined && (service.kind !== 'tray' || !(service.kgPerM >= 0)),
    );
    if (stray >= 0)
      return fail('HSP_POSITION_INVALID', `services[${stray}]: kgPerM is for trays only and must be >= 0`, [`services.${stray}.kgPerM`]);
    const badLoad = (params.pointLoads ?? []).findIndex(
      (item) => !(item.loadN >= 0) || !(item.positionMm >= 0 && item.positionMm <= params.spanMm),
    );
    if (badLoad >= 0)
      return fail('HSP_TRAPEZE_SPAN', `pointLoads[${badLoad}] needs loadN >= 0 and a position within the span`, [`pointLoads.${badLoad}`]);
    if (params.services.some((service) => !(service.alongMm >= 0) || (service.loadN !== undefined && !(service.loadN >= 0))))
      return fail('HSP_POSITION_INVALID', 'every service needs alongMm >= 0 and loadN >= 0', ['services']);
    if (params.reference !== undefined && params.memberId !== undefined)
      return fail('HSP_REFERENCE_INVALID', 'give memberId or reference, not both', ['reference']);
    if (catalogRows(doc, params.strut).length === 0)
      return fail('HSP_TRAPEZE_STRUT', `no catalogue row of strut type ${params.strut}`, ['strut']);
    const supports = getSupports(doc);
    const marks = new Set(Object.values(supports.trapezes).map((item) => item.mark));
    const proposal = proposeTag(doc, 'trapeze');
    const trapeze: PlacedTrapeze = {
      id: nextId('htrp'),
      mark: proposal?.ok === true ? proposal.tag : nextFreeId('TZ', (id) => marks.has(id), { pad: 4 }),
      strut: params.strut,
      spanMm: params.spanMm,
      mounting: params.mounting ?? 'hung',
      services: params.services.map((service) => ({
        ...(service.kind === undefined || service.kind === 'pipe' ? {} : { kind: service.kind }),
        ...(service.kgPerM === undefined ? {} : { kgPerM: service.kgPerM }),
        runId: service.runId,
        alongMm: service.alongMm,
        ...(service.loadN === undefined ? {} : { loadN: service.loadN }),
      })),
      pointLoads: (params.pointLoads ?? []).map((item) => ({
        positionMm: item.positionMm,
        loadN: item.loadN,
        ...(item.label === undefined ? {} : { label: item.label }),
      })),
      ...(params.firstOffsetMm === undefined ? {} : { firstOffsetMm: params.firstOffsetMm }),
      ...(params.overhangMm === undefined || params.overhangMm === 0 ? {} : { overhangMm: params.overhangMm }),
      ...(params.connectorType === undefined ? {} : { connectorType: params.connectorType }),
      ...(params.connectorDiameter === undefined ? {} : { connectorDiameter: params.connectorDiameter }),
      ...(params.structureType === undefined ? {} : { structureType: params.structureType }),
      ...(params.memberId === undefined ? {} : { memberId: params.memberId }),
      ...(params.reference === undefined ? {} : { reference: params.reference }),
    };
    const resolved = resolveTrapeze(doc, trapeze, collectSteelBars(doc));
    if (!resolved.ok) return fail(resolved.code, resolved.reason, ['services']);
    const next = withSupportEntities(
      withSupports(doc, {
        ...supports,
        trapezes: { ...supports.trapezes, [trapeze.id]: trapeze },
        trapezeOrder: [...supports.trapezeOrder, trapeze.id],
      }),
    );
    const options: LoadOptions = {
      source: 'weight',
      contents: params.contents ?? 'water',
      insulationDensityKgM3: params.insulationDensityKgM3,
    };
    const row = trapezeRow(resolved, analyseTrapeze(next, resolved, tributarySpans(next), options));
    const body = `${trapeze.id}/body`;
    const rods = row['rods'] as Array<{ side: string; lengthMm: number; diameter?: string | null }>;
    const stress = row['stressMpa'];
    return {
      document: next,
      summary: `Placed trapeze ${trapeze.mark} (${trapeze.id}): ${trapeze.mounting} strut ${trapeze.strut}, span ${trapeze.spanMm} mm, ${serviceCounts(trapeze.services)}${trapeze.pointLoads.length === 0 ? '' : ` + ${trapeze.pointLoads.length} point load(s)`}, ${trapeze.mounting === 'hung' ? 'rods' : 'posts'} ${rods.map((rod) => `${rod.side} ${+rod.lengthMm.toFixed(3)} mm${typeof rod.diameter === 'string' ? ` ${rod.diameter}` : ''}`).join(', ')}${typeof stress === 'number' ? `; strut stress ${stress.toFixed(2)} MPa` : ''}${typeof row['utilisation'] === 'number' ? `, utilisation ${(row['utilisation'] as number).toFixed(4)} (${String(row['governing'])})` : ''}${proposal?.ok === false ? `; ${proposal.reason} (default mark used)` : ''}.`,
      affected: [trapeze.id, ...(next.entities[body] === undefined ? [] : [body])],
      data: { trapeze: row },
    };
  },
});
