/** `place_designed_support` and `remove_designed_support` (S3P-HSP-04, FR-S3P-10, FR-SVC-08 / 09): a container support whose structure is steel members of a catalogue section inside the support. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { nextFreeId, nextId } from '@lib/id';
import { refuse } from '../codes';
import { withSupportEntities } from '../entities';
import { tributarySpans } from '../loads';
import { DESIGNED_FRAMES, DESIGNED_MAX_MM, getSupports, withSupports, type DesignedSupport } from '../model';
import { referenceSchema } from '../reference';
import { catalogRows } from '../resolveTrapeze';
import { analyseDesigned, designedRow } from './analysis';
import { resolveDesigned } from './resolve';

const dimension = (description: string): z.ZodNumber => z.number().positive().max(DESIGNED_MAX_MM).describe(description);

/**
 * @affects systems.supports.designed[new id] + its derived read-only body (posts and beam / arm)
 * @invariant member lengths, the load (tributary pipe weight), the statics and the body are re-derived from the pipe run, the section row and the base plane whenever they change; only the intent is stored; the support counts as a support of its run for tributary lengths
 * @failure non-mm document -> HSP_UNITS_UNSUPPORTED; unknown run / pipe / station off a horizontal leg -> HSP_LINE_UNKNOWN / HSP_DESIGNED_GEOMETRY; no section row -> HSP_DESIGNED_SECTION; missing dimension for the frame, T post eccentricity beyond the beam -> HSP_DESIGNED_GEOMETRY; base unknown / on the wrong side -> HSP_REFERENCE_UNKNOWN / HSP_REFERENCE_SIDE
 */
export const placeDesignedSupport = defineCommand({
  name: 'place_designed_support',
  description:
    'Place a designed (container) support: a support whose structure is built from steel members of one catalogue section inside the support. frame "goal_post": two posts widthMm apart standing on the base and a beam across under the pipe; ' +
    '"t_post": one post and a cross beam of length widthMm under the pipe, the pipe eccentricityMm off the post (default 0); "cantilever": a post beside the pipe (side left | right of the run direction) and an arm armMm long to the pipe axis; ' +
    '"box_frame": a closed rectangle of 4 members: two posts widthMm apart, a beam under the pipe and a beam over it, heightMm clear between them (pipe centred between the posts); ' +
    '"i_frame": two posts widthMm apart through a beam under the pipe and extending guideHeightMm above it (an H / I frame, the pipe centred). Box and I frames are rigid-jointed with hinged bases and are solved as planar frames (the pipe load at the lower beam mid span). ' +
    'section = catalogue component type of the steel section (import_support_catalog row with heightMm, sectionModulusMm3, inertiaMm4, elasticModulusMpa, allowableStressMpa and / or allowableMomentNm, weightKgPerM). base = the plane the posts stand on (elevation | plane | level | slab, as place_supports reference). ' +
    'runId / alongMm = the pipe run and the distance along it (horizontal leg). Posts, beam / arm lengths, the pipe load (tributary weight) and the statics (goal post: beam simply supported, M = P L / 4; T post and cantilever: M = P x reach; box and I frames: planar frame solve, governing member moment, base thrust) are re-derived when the pipe, section or base changes; the members are a derived body, clash bodies, BOM items and a drawing sheet. ' +
    'Next: check_supports, support_loads, support_bom, export_support_drawing. data.support = { id, mark, frame, members [{ name, role, lengthMm }], loadN, momentNm, stressMpa, utilisation, deflectionMm, thrustN (box / I frame) }.',
  params: z.object({
    runId: z.string().min(1).describe('Id of the pipe run the support carries.'),
    alongMm: z.number().min(0).max(1e9).describe('Distance from the run start along its centreline, mm (on a horizontal leg).'),
    frame: z
      .enum(DESIGNED_FRAMES)
      .describe(
        'goal_post (two posts and a beam), t_post (one post, a cross beam), cantilever (post and arm), box_frame (two posts, a beam under and a beam over the pipe: a closed rectangle) or i_frame (two posts through a beam under the pipe, extending guideHeightMm above it: an H / I frame).',
      ),
    section: z.string().min(1).describe('Catalogue component type of the steel section of every member.'),
    widthMm: dimension(
      'Goal post, box frame, I frame: distance between the post axes; T post: beam length (mm). Not for a cantilever.',
    ).optional(),
    heightMm: dimension(
      'Box frame: clear height from the underside of the pipe (top of the lower beam) to the underside of the upper beam, mm (at least the pipe diameter with insulation).',
    ).optional(),
    guideHeightMm: dimension(
      'I frame: how far the posts extend above the top of the beam, mm (the pipe is guided between them).',
    ).optional(),
    armMm: dimension('Cantilever: arm length from the post axis to the pipe axis, mm. Only for a cantilever.').optional(),
    eccentricityMm: z
      .number()
      .min(-DESIGNED_MAX_MM)
      .max(DESIGNED_MAX_MM)
      .describe('T post: pipe axis offset from the post axis across the run, mm (default 0).')
      .optional(),
    side: z.enum(['left', 'right']).describe('Cantilever: side of the run direction the post stands on (default left).').optional(),
    base: referenceSchema,
    contents: z
      .union([z.enum(['empty', 'water']), z.object({ densityKgM3: z.number().positive().describe('Contents density, kg/m3.') })])
      .describe('Pipe contents for the reported analysis: "empty", "water" (default) or { densityKgM3 }.')
      .optional(),
    insulationDensityKgM3: z.number().positive().describe('Insulation density, kg/m3 (insulated lines).').optional(),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, reason: string, paths: string[] = []): CommandResult =>
      refuse(doc, 'place_designed_support', code, reason, [], paths);
    if (doc.units !== 'mm') return fail('HSP_UNITS_UNSUPPORTED', 'the document is not in mm');
    const { frame } = params;
    if (frame !== 'cantilever' && params.widthMm === undefined) return fail('HSP_DESIGNED_GEOMETRY', `${frame} needs widthMm`, ['widthMm']);
    if (frame === 'box_frame' && params.heightMm === undefined)
      return fail('HSP_DESIGNED_GEOMETRY', 'box_frame needs heightMm', ['heightMm']);
    if (frame !== 'box_frame' && params.heightMm !== undefined)
      return fail('HSP_DESIGNED_GEOMETRY', 'heightMm is for a box frame', ['heightMm']);
    if (frame === 'i_frame' && params.guideHeightMm === undefined)
      return fail('HSP_DESIGNED_GEOMETRY', 'i_frame needs guideHeightMm', ['guideHeightMm']);
    if (frame !== 'i_frame' && params.guideHeightMm !== undefined)
      return fail('HSP_DESIGNED_GEOMETRY', 'guideHeightMm is for an I frame', ['guideHeightMm']);
    if (frame === 'cantilever' && params.armMm === undefined) return fail('HSP_DESIGNED_GEOMETRY', 'cantilever needs armMm', ['armMm']);
    if (frame !== 'cantilever' && (params.armMm !== undefined || params.side !== undefined))
      return fail('HSP_DESIGNED_GEOMETRY', 'armMm and side are for a cantilever', ['armMm']);
    if (frame === 'cantilever' && (params.widthMm !== undefined || params.eccentricityMm !== undefined))
      return fail('HSP_DESIGNED_GEOMETRY', 'widthMm and eccentricityMm are not for a cantilever', ['widthMm']);
    if (frame !== 't_post' && params.eccentricityMm !== undefined)
      return fail('HSP_DESIGNED_GEOMETRY', 'eccentricityMm is for a T post', ['eccentricityMm']);
    if (catalogRows(doc, params.section).length === 0)
      return fail('HSP_DESIGNED_SECTION', `no catalogue row of section type ${params.section}`, ['section']);
    const supports = getSupports(doc);
    const marks = new Set(Object.values(supports.designed).map((item) => item.mark));
    const designed: DesignedSupport = {
      id: nextId('hdsg'),
      mark: nextFreeId('DS', (id) => marks.has(id), { pad: 4 }),
      runId: params.runId,
      alongMm: params.alongMm,
      frame,
      section: params.section,
      ...(params.widthMm === undefined ? {} : { widthMm: params.widthMm }),
      ...(params.heightMm === undefined ? {} : { heightMm: params.heightMm }),
      ...(params.guideHeightMm === undefined ? {} : { guideHeightMm: params.guideHeightMm }),
      ...(params.armMm === undefined ? {} : { armMm: params.armMm }),
      ...(params.eccentricityMm === undefined || params.eccentricityMm === 0 ? {} : { eccentricityMm: params.eccentricityMm }),
      ...(params.side === undefined ? {} : { side: params.side }),
      base: params.base,
    };
    const resolved = resolveDesigned(doc, designed);
    if (!resolved.ok) return fail(resolved.code, resolved.reason, [resolved.code === 'HSP_LINE_UNKNOWN' ? 'runId' : 'base']);
    const next = withSupportEntities(
      withSupports(doc, {
        ...supports,
        designed: { ...supports.designed, [designed.id]: designed },
        designedOrder: [...supports.designedOrder, designed.id],
      }),
    );
    const analysis = analyseDesigned(resolved, tributarySpans(next), {
      source: 'weight',
      contents: params.contents ?? 'water',
      insulationDensityKgM3: params.insulationDensityKgM3,
    });
    const row = designedRow(resolved, analysis);
    const body = `${designed.id}/body`;
    const members = resolved.members.map((member) => ({ name: member.name, role: member.role, lengthMm: member.lengthMm }));
    return {
      document: next,
      summary: `Placed designed support ${designed.mark} (${designed.id}): ${frame} of ${params.section}, ${members.map((member) => `${member.name} ${+member.lengthMm.toFixed(3)} mm`).join(', ')} on ${resolved.groundLabel}${typeof row['utilisation'] === 'number' ? `; utilisation ${(row['utilisation'] as number).toFixed(4)}` : ''}.`,
      affected: [designed.id, ...(next.entities[body] === undefined ? [] : [body])],
      data: { support: { ...row, members } },
    };
  },
});

/**
 * @affects systems.supports.designed[id] (removed) and its derived body
 * @failure unknown id or mark -> HSP_SUPPORT_UNKNOWN
 */
export const removeDesignedSupport = defineCommand({
  name: 'remove_designed_support',
  description:
    'Remove a designed support by id or mark (place_designed_support); its derived body and clash bodies go with it and the pipe tributary lengths are re-read.',
  params: z.object({ supportId: z.string().min(1).describe('Id or mark of the designed support.') }),
  run: (doc, { supportId }): CommandResult => {
    const supports = getSupports(doc);
    const found = Object.values(supports.designed).find((item) => item.id === supportId || item.mark === supportId);
    if (found === undefined)
      return refuse(doc, 'remove_designed_support', 'HSP_SUPPORT_UNKNOWN', `no designed support ${supportId}`, [], ['supportId']);
    const { [found.id]: removed, ...designed } = supports.designed;
    void removed;
    const next = withSupportEntities(
      withSupports(doc, { ...supports, designed, designedOrder: supports.designedOrder.filter((id) => id !== found.id) }),
    );
    return { document: next, summary: `Removed designed support ${found.mark} (${found.id}).`, affected: [found.id, `${found.id}/body`] };
  },
});
