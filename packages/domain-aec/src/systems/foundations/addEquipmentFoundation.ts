/** `add_equipment_foundation` (gap 12 FR-S3P-15, TR-S3P-06): a block, pedestal or octagonal foundation under equipment, sized from its footprint and an edge distance. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { findEquipment } from '../ports/model';
import { refuse } from './codes';
import { withFoundationEntities, foundationEntityIds } from './entities';
import {
  CONCRETE_DENSITY_KG_M3,
  DEFAULT_BOLT_INSET_MM,
  DEFAULT_MASS_RATIO,
  FOUNDATION_TYPES,
  getFoundations,
  withFoundations,
  type FoundationRecord,
} from './model';
import { sizeOrProblem } from './size';

/**
 * @affects systems.foundations.foundations[equipment id] (one per equipment; a second call replaces it) + derived read-only bodies `efnd-<equipment id>/body` and `/grout`
 * @invariant the record keeps only inputs; plan, anchor bolts, volumes, mass ratio and loads are re-derived from the current equipment (size, location, angle, weight, foundation port), so the body follows the equipment when it moves or is revised; the concrete top is the equipment base minus the grout, the bottom heightMm below; the mass ratio is concrete mass / machine weight (grout excluded)
 * @failure unknown equipment -> EQF_EQUIPMENT_UNKNOWN; negative / zero inputs -> EQF_PARAM_INVALID; equipment without a plan footprint -> EQF_FOOTPRINT; a rotating machine under the minimum ratio -> EQF_MASS_RATIO warning in data.findings (the foundation is still created); rotating without a weight -> EQF_WEIGHT_UNKNOWN warning
 */
export const addEquipmentFoundation = defineCommand({
  name: 'add_equipment_foundation',
  description:
    'Place a concrete foundation under equipment (tag or element id), sized from its plan footprint + edgeMm on every side: type "block" = rectangle (footprint + 2 x edge), "pedestal" = rectangle round the anchor bolt pattern + 2 x edge (a ' +
    'plinth under the bolts), "octagon" = regular octagon across flats = footprint + 2 x edge (round footprints) or circumscribing the block (rectangular ones). The concrete is heightMm high with its top at the equipment base minus groutMm ' +
    '(grout pad, default 0, under the whole footprint). Anchor bolts: the boltHoles of a foundation service port of the equipment (add_equipment_port discipline "foundation") when it has them, else the footprint corners inset by boltInsetMm ' +
    '(default 75); a block / octagon grows to cover bolts outside the footprint. Mass ratio = concrete mass (volume x densityKgM3, default 2400) / machine weight; for rotating equipment (rotating true; default true for pumps and compressors, ' +
    'false otherwise) a ratio below minMassRatio (project default 3) adds the warning EQF_MASS_RATIO to data.findings (the foundation is still created), an unknown machine weight EQF_WEIGHT_UNKNOWN; soilBearingKpa adds EQF_BEARING when the bearing pressure under machine + concrete + grout exceeds it. ' +
    'One foundation per equipment: calling again replaces it. The foundation is a derived body of its equipment (re-derived when it moves or changes, read-only), a clash body, an IfcFooting in export_ifc and lines of quantity_takeoff (equipmentFoundation.*: concrete m3 / kg, formwork m2, grout m3, anchor bolts ea). ' +
    'Returns elementId, foundationId, type, blockMm [length, width, height], volumeM3, groutM3, massKg, machineKg, massRatio, minimumRatio, rotating, anchorBolts [[x, y]] (equipment frame, mm, sorted), anchorSource, takeoff, loads { machineKn, foundationKn, totalKn, bearingKpa } (vertical loads for a foundation check; check_foundations itself only reads portal-frame columns), findings[], bodyIds, replaced.',
  params: z.object({
    equipment: z.string().min(1).describe('Equipment tag (e.g. "P-101") or element id (e.g. "equipment-3").'),
    type: z
      .enum(FOUNDATION_TYPES)
      .describe('block: footprint + edge. pedestal: bolt pattern + edge. octagon: octagonal pad (round equipment).'),
    edgeMm: z
      .number()
      .min(0)
      .describe('Edge distance from the footprint (block, octagon) or from the outermost anchor bolt (pedestal) to the concrete edge, mm.'),
    heightMm: z.number().positive().describe('Concrete height, mm (below the grout).'),
    boltInsetMm: z
      .number()
      .min(0)
      .optional()
      .describe(
        'Distance of the anchor bolts from the footprint edge when the equipment has no foundation port with boltHoles, mm. Default 75.',
      ),
    groutMm: z
      .number()
      .min(0)
      .optional()
      .describe('Grout pad thickness between the concrete top and the equipment base, mm. Default 0 (none).'),
    rotating: z
      .boolean()
      .optional()
      .describe('Rotating equipment: the mass ratio is checked against minMassRatio. Default true for pumps and compressors, else false.'),
    minMassRatio: z
      .number()
      .positive()
      .optional()
      .describe('Minimum concrete / machine mass ratio of rotating equipment. Default 3 (project default).'),
    densityKgM3: z.number().positive().optional().describe('Concrete density, kg/m3. Default 2400.'),
    soilBearingKpa: z
      .number()
      .positive()
      .optional()
      .describe('Allowable soil bearing pressure, kPa: adds EQF_BEARING when exceeded. Default: not checked.'),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, reason: string, paths: string[] = []): CommandResult =>
      refuse(doc, 'add_equipment_foundation', code, reason, [], paths);
    const element = findEquipment(doc, params.equipment);
    if (element === undefined) return fail('EQF_EQUIPMENT_UNKNOWN', `no equipment ${params.equipment}`, ['equipment']);
    const template = element.plant?.template;
    const rotating = params.rotating ?? (template?.kind === 'pump' || (template?.kind === 'assembly' && template.rotating));
    const record: FoundationRecord = {
      id: element.id,
      type: params.type,
      edgeMm: params.edgeMm,
      heightMm: params.heightMm,
      boltInsetMm: params.boltInsetMm ?? DEFAULT_BOLT_INSET_MM,
      groutMm: params.groutMm ?? 0,
      rotating,
      minMassRatio: params.minMassRatio ?? DEFAULT_MASS_RATIO,
      densityKgM3: params.densityKgM3 ?? CONCRETE_DENSITY_KG_M3,
      ...(params.soilBearingKpa === undefined ? {} : { soilBearingKpa: params.soilBearingKpa }),
    };
    const slice = getFoundations(doc);
    const replaced = Object.hasOwn(slice.foundations, element.id);
    const next0 = withFoundations(doc, {
      ...slice,
      foundations: { ...slice.foundations, [element.id]: record },
      foundationOrder: replaced ? slice.foundationOrder : [...slice.foundationOrder, element.id],
    });
    const sized = sizeOrProblem(next0, record);
    if (sized === null) return fail('EQF_FOOTPRINT', `${element.mark} has no plan footprint or level`, ['equipment']);
    if ('problem' in sized) return fail('EQF_PARAM_INVALID', `${element.mark}: ${sized.problem}`, ['boltInsetMm', 'edgeMm']);
    const next = withFoundationEntities(next0);
    const bodyIds = [...foundationEntityIds(next)].filter((id) => id.startsWith(`efnd-${element.id}/`));
    const [length, width, height] = sized.blockMm.map((value) => Math.round(value * 1e6) / 1e6) as [number, number, number];
    const ratio = sized.massRatio === null ? 'n/a' : `${+sized.massRatio.toFixed(4)}`;
    return {
      document: next,
      summary:
        `${replaced ? 'Replaced' : 'Added'} ${params.type} foundation ${length} x ${width} x ${height} mm under ${element.mark}: ${sized.volumeM3} m3 concrete, ${sized.massKg} kg, ` +
        `machine ${sized.machineKg} kg, mass ratio ${ratio}${rotating ? ` (rotating, minimum ${record.minMassRatio})` : ''}, ${sized.anchorBolts.length} anchor bolt(s) from the ${sized.anchorSource === 'port' ? 'foundation port' : 'equipment base'}` +
        `${sized.findings.length > 0 ? `; ${sized.findings.map((finding) => finding.code).join(', ')}` : ''}.`,
      affected: [element.id, ...bodyIds],
      data: {
        elementId: element.id,
        foundationId: element.id,
        type: params.type,
        blockMm: [length, width, height],
        volumeM3: sized.volumeM3,
        groutM3: sized.groutM3,
        massKg: sized.massKg,
        machineKg: sized.machineKg,
        massRatio: sized.massRatio,
        minimumRatio: record.minMassRatio,
        rotating,
        anchorBolts: sized.anchorBolts,
        anchorSource: sized.anchorSource,
        takeoff: {
          concreteM3: sized.volumeM3,
          concreteKg: sized.massKg,
          groutM3: sized.groutM3,
          formworkM2: sized.formworkM2,
          anchorBolts: sized.anchorBolts.length,
        },
        loads: sized.loads,
        findings: sized.findings,
        bodyIds,
        replaced,
      },
    };
  },
});
