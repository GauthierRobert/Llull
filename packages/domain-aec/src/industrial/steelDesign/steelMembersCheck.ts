import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { unknownLevelFailure } from '../../building/levelLookup';
import { defineCommand, z } from '@core/commands/schema';
import { noop, report } from '@core/commands/noop';
import { isFiniteNumber, isPositiveNumber, isNonNegativeNumber } from '@lib/isFiniteNumber';
import { round } from '../../shared/numeric';
import { toCsv } from '@lib/csv';
import { maxOf } from '@lib/arrayExtrema';
import { briefList } from '../../shared/briefList';
import { highestUtilisation } from '../common/utilisation';
import { analyseSteelStructure } from './steelStructureAnalysis';
import { rackReports } from './steelRackReport';

const ASSUMPTIONS: ReadonlyArray<string> = [
  'Loads: EN 1990 ULS 1.35 G + 1.5 Q; SLS G + Q. G = self weight (catalogue kg/m), own weight of the floor slabs, floor dead load, equipment operating weight, pipes (steel wall + contents) and cable trays; Q = imposed floor load. No imposed-load reduction factors.',
  'Floor slabs (role floor): the slab area (openings removed) is rastered; each cell bears on the nearest beam in plan whose top of steel lies at the slab underside (-60 / +20 mm) — the 45° tributary rule (triangles on the short sides, trapezoids on the long sides of a rectangular bay), ties split. The own weight of a slab (slabSelfWeight, default true) is thickness x unit weight, layer by layer: the density of the document material of that name, else reinforced concrete 25, cement screed / mortar 23, steel 78.5 kN/m³ (EN 1991-1-1 Annex A); a grating slab has none (floorDeadLoad), another material without a density is warned; data.loads.floors[].selfWeightKnM2 is the value used. floorDeadLoad comes on top. Imposed load is not applied under equipment footprints. Grating panels (add_grating, add_access_platform) are surfaces of their own: dead load = the catalogue kg/m² of the type (not floorDeadLoad), imposed = the panel imposedLoadKPa when set, else imposedLoad; they bear on the beams at their underside (-bar depth, -60 / +20 mm) and are listed in data.loads.floors[] with kind "grating". Steel-stair landings (stairLandingLoad { imposedKPa, source }, source required) are surfaces too (kind "landing", id <stair id>:landing-<n>): dead load = the tread type kg/m², imposed = the cited value, bearing on the beams at their underside; with the same stairLandingLoad the flights are carried too (data.loads.stairFlights[]): treads + stringers + imposedKPa x tread plan area, half at the foot and half at the top of each flight, as point loads at the four stringer ends on the nearest beam at the level of the surface each end rests on (the foot of the first flight is not warned: it may stand on grade). The imposed value for treads is the same caller input, never a built-in code value.',
  'Equipment: its footprint is rastered; the weight (kg × 9.80665) goes to the beams nearest each cell, proportional to footprint area per bay, through the floor slab under it, else directly onto beams whose top of steel is at its base. Equipment on grade is reported and not carried.',
  'Pipes and cable trays: a run rests on a beam where it crosses the beam in plan with its underside within 10 mm of the beam top of steel; each support takes the weight per metre over half the span to the neighbouring supports (end supports also the overhang to the run end). Pipe wall = standard wall (ASME B36.10M) of the outside diameter.',
  'Pipes with supports (add_pipe_support): only their supports carry them. Each support that bears on steel takes the weight per metre over half the span to its neighbours (the full overhang to a free end; half the span to an end carried by equipment or a header, whose nozzle takes the rest) as a point load on its member: on a floor beam at the support (a shoe, guide or anchor restrains the top flange like a resting pipe; a hanger does not), or axially on a column (a bracket off the column is noted: eccentricity not checked). Unattached supports carry nothing and are warned. A pipe with no support and both ends carried by equipment or headers within the table span (check_pipe_supports) rests on its nozzles: no warning.',
  'Beams: simply supported between their end nodes unless a joint is rigid (moment frames below); end reactions go to the column at the node, or to the beam they frame into. LTB is assumed restrained by the floor (grating) or the pipes / trays on the top flange; beams with neither are checked for LTB with C1 = 1.0 over the full span.',
  'Columns outside moment frames: braced, pin-ended beams (no connection eccentricity), axial load = sum of the beam reactions above the segment plus self weight, checked per segment between beam levels with Lcr = segment length about both axes (EN 1993-1-1 Tab. 6.2 curves; rolled I/H a/b or b/c, welded I (WI / WIT) b/c, or c/d for flanges over 40 mm, hot-finished hollow a, fabricated can c; LTB by §6.3.2.3 with Tab. 6.5: rolled b/c, welded c/d for h/b up to / above 2).',
  'Bracing: equivalent horizontal forces φ × factored vertical load per floor level accumulate down the storeys, are applied in X and Y separately, shared equally by the bracing planes of the direction and by their braced bays. X-bracing is tension-only; chords of a braced bay take the panel shear as compression.',
  'Moment frames: columns and beams in one vertical plane x = const or y = const joined by rigid beam joints (startJoint / endJoint rigid, on a column) are solved as a 2D frame (direct stiffness, pinned beam ends released, column bases pinned or fixed by baseFixity / base plate fixity; a column belongs to one frame plane). Loads: the beam loads above, the reactions of pinned beams on the frame columns and the column weight. Notional horizontal forces φ × the factored vertical load at each beam level act in both directions (EN 1993-1-1 §5.3.2) with 1.35 G + 1.5 Q; the storey drift under G + Q + the same forces is limited to h / swayRatio. αcr = h / (200 δ) from the drift under V / 200 (Horne); αcr < 3 fails and all moments are amplified by 1 / (1 - 1 / αcr) when αcr < 10 (conservative). Beams: N + M interaction (§6.3.3) with LTB over the span (sagging, unless restrained) and over the hogging length at rigid ends, section N + M with the shear reduction (§6.2.8), shear, deflection relative to the chord (cantilever: 2L). Columns: §6.3.3 with Lcr = storey piece on the axis the frame plane bends (the roll decides: 0 puts the depth along X), section N + M, shear. A frame is the lateral system of its direction for the storeys below its highest beam.',
  'Sections: area / inertia from the outline without root radii (about 4-5 % conservative), shear area h·tw, class 4 and angle / channel / cold-formed sections are reported as not analysed. γM0 = γM1 = 1.0; fy from the member grade (thickness ≤ 40 mm). Members with roof, wind or crane roles (rafter, purlin, rail, crane) are not analysed here.',
];

/** The refusal text of a bad `stairLandingLoad` (blank source, negative or non-finite load), or null. */
function landingLoadProblem(landing: { readonly imposedKPa: number; readonly source: string } | undefined): string | null {
  if (landing === undefined) return null;
  if (landing.source.trim() === '')
    return 'check_steel_members failed: stairLandingLoad.source is blank: cite the live-load source (code clause or load schedule) of the landings.';
  return isNonNegativeNumber(landing.imposedKPa) ? null : 'check_steel_members failed: stairLandingLoad.imposedKPa must be a number >= 0.';
}

/** The part of the summary that names the slab own weight used. */
function slabWeightText(floors: ReturnType<typeof analyseSteelStructure>['floors'], included: boolean): string {
  const slabs = floors.filter((floor) => floor.kind === 'slab');
  if (slabs.length === 0) return '';
  if (!included) return ', slab own weight NOT included';
  return `, slab own weight up to ${round(maxOf(slabs.map((floor) => floor.selfWeightKnM2)), 2)} kN/m²`;
}

/**
 * @affects none; data = { ok, members: MemberRow[], totals, loads, storeys, frames, warnings, csv }
 * @invariant every steel member of the model (or level filter) has exactly one row; utilisation 1.0 = at resistance
 * @failure negative loads / unknown level / no steel members -> no-op, no data
 */
export const checkSteelMembers = defineCommand({
  name: 'check_steel_members',
  annotations: { readOnly: true, idempotent: true },
  description:
    'General EN 1993-1-1 member verification of a steel structure built from add_steel_member (multi-storey process structures, pipe ' +
    'racks, platforms, halls), with the loads derived from the model: self weight, floor slabs (add_slab role floor) with their own weight + dead + imposed ' +
    'load, equipment operating weight (add_equipment weight, kg), pipes (add_pipe_run, steel + contents; carried by their ' +
    'add_pipe_support supports, else resting on beams) and cable trays resting on beams. ULS 1.35 G + 1.5 Q, SLS G + Q. Beams (role ' +
    'beam, horizontal) are simply supported between end nodes, with floor load shared by the 45° tributary rule and equipment by ' +
    'footprint area per bay; checked for bending (+ lateral-torsional buckling when nothing restrains the top flange), shear and ' +
    'deflection ≤ span/250. Columns are checked per storey segment between beam levels for Npl,Rd and flexural buckling Nb,Rd (Lcr = ' +
    'segment length). Braces (role brace, in an X or Y vertical plane) carry the EN 1993-1-1 §5.3.2 equivalent horizontal forces ' +
    '(notionalFactor × factored vertical load per level), tension-only in X-bracing, with slenderness ≤ 300; the horizontal members of a ' +
    'braced bay are checked as struts. Returns data.members: one row per steel member { id, mark, role, profile, check (governing ' +
    'check), utilisation (1.0 = at resistance), ok, governing (combination), detail, checks, forces } — members that cannot be analysed ' +
    '(profile not in the catalogue, class 4, roles rafter / purlin / rail / crane, inclined columns) appear with check "not analysed", ' +
    'ok false and the reason; data.ok is true only when every member is analysed and passes. data.warnings lists model gaps (equipment ' +
    'on grade, pipes resting on nothing, directions without bracing or moment frames, beam ends bearing on nothing). Beam-column ' +
    'connections are pinned unless a beam declares startJoint / endJoint "rigid" (add_steel_member / update_steel_member): columns and ' +
    'rigidly connected beams in one X or Y vertical plane (a pipe rack bent) are then analysed as a 2D moment frame (column bases pinned ' +
    'or baseFixity "fixed"): 1.35 G + 1.5 Q with the notional forces in both directions, joint moments in forces.jointMomentStart / ' +
    'jointMomentEnd, N + M interaction, storey drift ≤ h / swayRatio, αcr ≥ 3 (moments amplified below 10); data.frames lists them and ' +
    'they count as the lateral system of their direction. A rigid joint to nothing or to a beam, a frame mechanism or a column roll ' +
    'between the principal axes leave the members "not analysed" with the reason. A preliminary check, not a substitute for the engineer ' +
    'of record. data.racks lists each generated pipe rack (add_pipe_rack): members, analysed, failing, maxUtilisation and pipeLoadKn (the weight of the pipes and trays that bear on its steel, the same load path as above); a rack whose members no longer match its stored parameters is stale: data.ok is false and a warning names update_pipe_rack. ' +
    'See data.loads.assumptions for every load-path rule.',
  params: z.object({
    floorDeadLoad: z
      .number()
      .optional()
      .describe(
        'Permanent load of floor gratings / finishes, kN/m², on every floor slab (add_slab role floor), on top of the own weight of the slab. Default 0.5.',
      ),
    slabSelfWeight: z
      .boolean()
      .optional()
      .describe(
        'Add the own weight of the floor slabs from their thickness and material (concrete 25 kN/m³). Default true; false when floorDeadLoad already contains it.',
      ),
    imposedLoad: z
      .number()
      .optional()
      .describe(
        'Imposed load on floors, kN/m² (process-plant floors, EN 1991-1-1 category E-like), applied on the floor area not occupied by equipment. Default 5.0.',
      ),
    pipeContentDensity: z
      .number()
      .optional()
      .describe('Density of the pipe contents, kg/m³: 1000 = water-filled (default, operating / hydrotest), 0 = empty pipes.'),
    stairLandingLoad: z
      .object({
        imposedKPa: z.number().describe('Imposed (live) load on the landings, kN/m², >= 0.'),
        source: z.string().describe('Where the value comes from (code clause, project load schedule): required, refused when blank.'),
      })
      .optional()
      .describe(
        'Loads the landings of steel stairs (add_steel_stair): their self weight (the tread type kg/m²) and this imposed load bear on the beams at the landing underside; the same imposed load acts on the treads of the flights, carried to the beams under the stringer ends. The repo carries no live-load row for stairs, so the value and its source must be cited here; without it landings are not loaded (a warning names them).',
      ),
    cableTrayWeight: z.number().optional().describe('Weight of a cable tray including its cables, kg per metre of run. Default 75.'),
    notionalFactor: z
      .number()
      .optional()
      .describe(
        'Equivalent horizontal force as a fraction of the factored vertical load at each floor level (EN 1993-1-1 §5.3.2 φ0 = 1/200 = 0.005, no αh / αm reduction). Default 0.005.',
      ),
    deflectionRatio: z.number().optional().describe('Beam deflection limit as span / n under G + Q. Default 250 (L/250).'),
    swayRatio: z
      .number()
      .optional()
      .describe('Storey drift limit of moment frames as storey height / n under G + Q + notional horizontal forces. Default 300 (h/300).'),
    levelId: z
      .string()
      .optional()
      .describe(
        'Only report the members of this level id. The whole model is always analysed (column loads come from beams on other levels). Default: every level.',
      ),
  }),
  run: (doc: CadDocument, params): CommandResult => {
    const {
      floorDeadLoad = 0.5,
      slabSelfWeight = true,
      imposedLoad = 5,
      pipeContentDensity = 1000,
      cableTrayWeight = 75,
      notionalFactor = 0.005,
      deflectionRatio = 250,
      swayRatio = 300,
    } = params;
    const nonNegative = [floorDeadLoad, imposedLoad, pipeContentDensity, cableTrayWeight].every(isNonNegativeNumber);
    if (!nonNegative) {
      return noop(
        doc,
        'check_steel_members failed: floorDeadLoad, imposedLoad, pipeContentDensity and cableTrayWeight must be numbers >= 0.',
      );
    }
    if (!(isFiniteNumber(notionalFactor) && notionalFactor >= 0 && notionalFactor <= 0.1))
      return noop(doc, 'check_steel_members failed: notionalFactor must be a number in [0, 0.1].');
    if (!isPositiveNumber(deflectionRatio)) return noop(doc, 'check_steel_members failed: deflectionRatio must be a number > 0.');
    const landing = params.stairLandingLoad;
    const landingProblem = landingLoadProblem(landing);
    if (landingProblem !== null) return noop(doc, landingProblem);
    const unknownLevel = unknownLevelFailure(doc, 'check_steel_members', params.levelId);
    if (unknownLevel) return unknownLevel;
    if (!isPositiveNumber(swayRatio)) return noop(doc, 'check_steel_members failed: swayRatio must be a number > 0.');
    const analysis = analyseSteelStructure(doc, {
      floorDeadLoad,
      slabSelfWeight,
      imposedLoad,
      stairLandingLoad: landing,
      pipeContentDensity,
      cableTrayWeight,
      notionalFactor,
      deflectionRatio,
      swayRatio,
    });
    if (analysis.rows.length === 0) return noop(doc, 'check_steel_members failed: the model has no steel members (add_steel_member).');
    const members = analysis.rows.filter((row) => params.levelId === undefined || row.levelId === params.levelId);
    if (members.length === 0) return noop(doc, `check_steel_members failed: level '${params.levelId ?? ''}' has no steel members.`);
    const racks = rackReports(doc, analysis.rows, analysis.lines, analysis.massKg).filter(
      (rack) => params.levelId === undefined || rack.levelId === params.levelId,
    );
    const staleRacks = racks.filter((rack) => rack.stale);
    const analysed = members.filter((row) => row.analysed);
    const failing = analysed.filter((row) => !row.ok);
    const notAnalysed = members.filter((row) => !row.analysed);
    const worst = highestUtilisation(analysed);
    const steelMassKg = members.reduce((sum, row) => sum + (analysis.massKg.get(row.id) ?? 0), 0);
    const csv = toCsv(
      ['Mark', 'Role', 'Profile', 'Level', 'Check', 'Utilisation', 'Status', 'Governing', 'Detail'],
      members.map((row) => [
        row.mark,
        row.role,
        row.profile,
        row.levelId,
        row.check,
        row.utilisation,
        !row.analysed ? 'NOT ANALYSED' : row.ok ? 'OK' : 'FAIL',
        row.governing,
        row.detail,
      ]),
    );
    const list = (rows: typeof members): string =>
      briefList(rows, (row) => `${row.mark} ${row.profile}${row.analysed ? ` ${row.utilisation}` : ''}`);
    const frameText = analysis.frames.length === 0 ? '' : `, ${analysis.frames.length} moment frame(s)`;
    const slabText = slabWeightText(analysis.floors, slabSelfWeight);
    const summary =
      `Steel member check (G ${floorDeadLoad} + Q ${imposedLoad} kN/m² floors${slabText}, φ ${notionalFactor}): ` +
      `${members.length} member(s), ${analysed.length} analysed, ${notAnalysed.length} not analysed${frameText}; ` +
      `max utilisation ${worst?.utilisation ?? 0} (${worst?.mark ?? '—'} ${worst?.profile ?? ''}, ${worst?.check ?? '—'}); ` +
      (failing.length === 0 ? 'all analysed members OK' : `${failing.length} failure(s): ${list(failing)}`) +
      (notAnalysed.length === 0 ? '' : `; not analysed: ${list(notAnalysed)}`) +
      (racks.length === 0 ? '' : `; ${racks.length} pipe rack(s) (data.racks)`) +
      (staleRacks.length === 0
        ? ''
        : `; STALE pipe rack(s) ${staleRacks.map((rack) => rack.mark).join(', ')} no longer match their parameters: update_pipe_rack { assemblyId } re-derives them`) +
      (analysis.warnings.length === 0 ? '.' : `; ${analysis.warnings.length} warning(s) in data.warnings.`);
    return report(doc, summary, {
      ok: failing.length === 0 && notAnalysed.length === 0 && staleRacks.length === 0,
      members,
      csv,
      totals: {
        members: members.length,
        analysed: analysed.length,
        notAnalysed: notAnalysed.length,
        failing: failing.length,
        maxUtilisation: worst?.utilisation ?? 0,
        maxUtilisationMark: worst?.mark ?? null,
        steelMassKg: round(steelMassKg, 1),
      },
      failures: failing.map((row) => row.id),
      notAnalysed: notAnalysed.map((row) => row.id),
      loads: {
        floorDeadLoad,
        slabSelfWeight,
        imposedLoad,
        pipeContentDensity,
        cableTrayWeight,
        notionalFactor,
        deflectionRatio,
        swayRatio,
        floors: analysis.floors,
        equipment: analysis.equipment,
        stairFlights: analysis.stairFlights,
        lines: analysis.lines,
        assumptions: ASSUMPTIONS,
      },
      storeys: analysis.storeys,
      frames: analysis.frames,
      racks,
      warnings: [
        ...analysis.warnings,
        ...staleRacks.map(
          (rack) =>
            `pipe rack ${rack.mark} (${rack.assemblyId}) is stale: ${rack.staleReason ?? ''}; its members are checked as they are in the model`,
        ),
      ],
    });
  },
});
