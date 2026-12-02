/** set_part_idealization: declare which solids an analysis meshes, and how (solid tets, shell on the midsurface, plane stress, beam line). */

import type { AnalysisCase, Idealization } from '@core/model/analysis';
import { is3D } from '@core/model/types';
import { isVec3 } from '@lib/vec3';
import { defineCommand, looseVec3, z } from '@core/commands/schema';
import { changed } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { caseOf, withCase } from '../shared/access';
import { refuseCode } from '../shared/codes';
import { analysisIdSchema } from '../shared/schemas';
import { resolveBeam } from '../beam/idealize';
import { resolvePlaneStress, resolveShell, type ResolvedIdealization } from '../shell/idealize';
import type { MidsurfaceRefusal } from '../shell/types';

const STRUCTURAL_2D: ReadonlySet<string> = new Set(['static', 'modal', 'buckling', 'nonlinear_static']);
/** The nonlinear lane writes plane-stress / plane-strain parts (PHY-16 M3 FE springback), not shells or beams. */
const PLANAR_ONLY: ReadonlySet<string> = new Set(['nonlinear_static']);

/**
 * @affects doc.analysis.cases[analysisId].parts (adds or re-sets one part; affected: [analysisId])
 * @invariant shell: thickness stored as a number (given, the laminate's, or the single wall thickness of the midsurface); plane_stress / plane_strain: source faces in
 *   z = 0; shell / plane_stress / plane_strain only in static / modal / buckling cases; setting the same idealization again is a no-change success
 * @invariant beam: a box (axis = longest side, or beamAxis) or a cylinder; axis, orientation and section stored resolved; all parts of a beam case are beams (llull meshes them itself, no Netgen)
 * @failure beam of another kind, an ambiguous / mismatched axis or orientation, a bad section, length < 2 depths, or beams mixed with other idealizations -> FEA_BEAM_*;
 *   unknown analysis -> FEA_ANALYSIS_NOT_FOUND; missing / 2D entity, or shell / plane_stress / plane_strain in another case type -> FEA_PART_INVALID;
 *   plane_stress / plane_strain without thickness / sourceFacesNear -> FEA_PARAM_INVALID; midsurface / laminate / plane refusals (FEA_MIDSURFACE_*,
 *   FEA_KERNEL_OCC_REQUIRED, FEA_COMPOSITE_*, FEA_PLANE_STRESS_NOT_XY)
 * @invariant kernel-optional: face-paired mid-surfaces of solids need the exact kernel (named refusal without); sheet-metal parts and box plates need none
 */
export const setPartIdealization = defineCommand({
  name: 'set_part_idealization',
  annotations: { kernelOptional: true },
  description:
    'Add a 3D solid to an analysis as a meshed part. idealization "solid" (default): 3D tetrahedra. "shell": shell elements on the midsurface ' +
    '(sheet-metal parts and box plates need no kernel; other solids are face-paired on the exact OCC kernel: planar walls <= maxThickness), ' +
    'thickness = the wall thickness found (or give it), offset mid | top | bottom, optional compositePartId (06 CMP part: its laminateSectionId section, or its whole-face plies: ' +
    'a composite shell section). "plane_stress": 2D elements on the face near sourceFacesNear, which must lie in z = 0, with thickness. "plane_strain": the same face in z = 0 meshed with CPE elements (plane strain: eps_zz = 0, sigma_zz = nu (sigma_xx + sigma_yy); thickness only sets the slab the solver extrudes, forces are totals over it); the K of a through crack in a thick plate is a plane-strain K (compute_k_from_fe reads the CPE blocks as plane strain). Shell ' +
    'plane_stress and plane_strain are for static, modal and buckling cases. "beam": a straight prism (a box along its longest side or beamAxis, or a cylinder) meshed as a line of B32 (mesh order 2) / B31 (order 1) elements, ' +
    'element size = globalSize; axis, length and section come from the geometry (box: rectangular, cylinder: circular) unless beamSection is given (rect | circ | pipe); ' +
    'beamOrientation = the direction of the section local 1-axis (the rectangle width). Beams are for static, modal and buckling cases (not nonlinear), ONE beam part per analysis (parts are not connected) and no solid or shell parts next to it; ' +
    'constraints and loads sit on the beam END faces (facesNear), edges or points and map to the nearest beam nodes (fixed = 3 translations + 3 rotations; the nearest edge of a rectangular section decides an edgesNear point: a long edge selects the whole line, an end-face edge its end node; a fixed support on a long-edge target clamps all 6 dofs on EVERY node, i.e. the whole member is fixed, it is not resting on a wall); pressure and remote forces are not built. ' +
    'Results are displacements of the axis (peak section stress in STRESS). Constraints and loads still name points on the SOLID: a point on a side face ' +
    'of a plate targets the shell edge there. Preview the midsurface with extract_midsurface. Lengths in document units. The part needs a ' +
    'material (assign_material) before solving, except a composite shell.',
  params: z.object({
    analysisId: analysisIdSchema,
    entityId: z
      .string()
      .describe('Id of the 3D solid entity to analyse (box, cylinder, extrusion, boolean result, sheet-metal part, ...).'),
    idealization: z
      .enum(['solid', 'plane_stress', 'plane_strain', 'shell', 'beam'])
      .optional()
      .describe('solid (default) | shell | plane_stress | plane_strain | beam (straight prismatic part as a line of beam elements).'),
    beamSection: z
      .object({
        kind: z
          .enum(['rect', 'circ', 'pipe'])
          .describe('Section shape: rect (width x height), circ (solid circle) or pipe (hollow circle).'),
        width: z.number().positive().optional().describe('rect: section size along the local 1-axis (beamOrientation), document units.'),
        height: z
          .number()
          .positive()
          .optional()
          .describe('rect: section size along the local 2-axis (normal to beamOrientation and the beam axis), document units.'),
        diameter: z.number().positive().optional().describe('circ: diameter, document units.'),
        outerDiameter: z.number().positive().optional().describe('pipe: outer diameter, document units.'),
        wallThickness: z.number().positive().optional().describe('pipe: wall thickness, document units (< outerDiameter / 2).'),
      })
      .optional()
      .describe('Beam: explicit section (default: read from the geometry, rect for a box, circ for a cylinder). Dimensions per kind only.'),
    beamAxis: looseVec3(
      'World direction of the beam axis (default: the longest side of a box, the axis of a cylinder). A box needs it when two sides tie; it must run along a side.',
    )
      .optional()
      .describe('Beam: world direction of the beam axis.'),
    beamOrientation: looseVec3('World direction of the section local 1-axis, normal to the beam axis.')
      .optional()
      .describe(
        'Beam: direction of the section local 1-axis (default: along the larger cross side of a box; a cylinder is circular, any normal). With a section read from a box it must run along a cross side.',
      ),
    thickness: z
      .number()
      .positive()
      .optional()
      .describe(
        'Shell: section thickness (default: the wall thickness of the midsurface, or the laminate). plane_stress / plane_strain: required.',
      ),
    offset: z
      .enum(['mid', 'top', 'bottom'])
      .optional()
      .describe('Shell: meshed reference surface, the midsurface (default) or the top / bottom wall surface.'),
    maxThickness: z
      .number()
      .positive()
      .optional()
      .describe('Shell: thickest wall that pairs into a midsurface (default 1.01 x thickness; needed for face pairing without thickness).'),
    angularTolDeg: z.number().min(0).max(30).optional().describe('Shell: largest angle between two paired faces, degrees (default 1).'),
    midsurfaceMinCoverage: z
      .number()
      .min(0)
      .max(1)
      .optional()
      .describe('Shell: paired-area fraction the midsurface needs (default 0.98). Lowering it meshes a partial midsurface: justify it.'),
    compositePartId: z.string().optional().describe('Shell: id of the 06 CMP composite part laid up on this entity (composite section).'),
    laminateSectionId: z
      .string()
      .optional()
      .describe(
        'Shell + compositePartId: id of a laminate section of that part (create_laminate_sections, e.g. one per zone); default: its whole-face plies.',
      ),
    sourceFacesNear: z
      .array(looseVec3('Point on (or near) a planar face of the solid in z = 0, document units.'))
      .optional()
      .describe('plane_stress / plane_strain: points picking the face(s) that form the 2D domain.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const { analysisId, entityId, idealization: kind = 'solid' } = params;
    const fail = (code: string, message: string, ids: readonly string[], paths: readonly string[] = []): CommandResult =>
      refuseCode(doc, 'set_part_idealization', code, message, ids, paths);
    const analysisCase = caseOf(doc, analysisId);
    if (analysisCase === undefined) return fail('FEA_ANALYSIS_NOT_FOUND', `no analysis '${analysisId}'`, [analysisId], ['analysisId']);
    const entity = Object.hasOwn(doc.entities, entityId) ? doc.entities[entityId] : undefined;
    if (entity === undefined) return fail('FEA_PART_INVALID', `entity '${entityId}' does not exist`, [entityId], ['entityId']);
    if (!is3D(entity))
      return fail('FEA_PART_INVALID', `entity '${entityId}' is 2D (${entity.kind}); parts must be solids`, [entityId], ['entityId']);
    if (kind !== 'solid' && !STRUCTURAL_2D.has(analysisCase.type))
      return fail(
        'FEA_PART_INVALID',
        `${kind} parts are built for static, modal, buckling and nonlinear_static cases, not '${analysisCase.type}'`,
        [entityId],
        ['idealization'],
      );
    if ((kind === 'shell' || kind === 'beam') && PLANAR_ONLY.has(analysisCase.type))
      return fail(
        'FEA_PART_INVALID',
        `${kind} parts are not built for '${analysisCase.type}' cases (plane_stress and plane_strain are)`,
        [entityId],
        ['idealization'],
      );
    const others = Object.entries(analysisCase.parts).filter(([id]) => id !== entityId);
    if (kind === 'beam' && others.some(([, other]) => other.kind === 'beam'))
      return fail(
        'FEA_BEAM_MULTIPLE_UNSUPPORTED',
        `'${analysisId}' already has the beam part ${others
          .filter(([, other]) => other.kind === 'beam')
          .map(([id]) => id)
          .join(', ')}: beam parts are not connected (no shared nodes, no joints), so one beam part per analysis`,
        [entityId],
        ['entityId'],
      );
    if (others.some(([, other]) => (other.kind === 'beam') !== (kind === 'beam')))
      return fail(
        'FEA_BEAM_MIXED_UNSUPPORTED',
        `beam parts cannot be mixed with other idealizations in one analysis (llull meshes beams itself, the others go to Netgen): '${analysisId}' has ${others.map(([id, other]) => `${id} (${other.kind})`).join(', ')}`,
        [entityId],
        ['idealization'],
      );
    const kernel = ctx?.kernel ?? null;
    let resolved: ResolvedIdealization | MidsurfaceRefusal;
    if (kind === 'solid') resolved = { idealization: { kind: 'solid' }, note: 'solid' };
    else if (kind === 'beam') {
      if (params.beamAxis !== undefined && !isVec3(params.beamAxis))
        return fail('FEA_PARAM_INVALID', 'beamAxis must be a finite [x, y, z]', [entityId], ['beamAxis']);
      if (params.beamOrientation !== undefined && !isVec3(params.beamOrientation))
        return fail('FEA_PARAM_INVALID', 'beamOrientation must be a finite [x, y, z]', [entityId], ['beamOrientation']);
      resolved = resolveBeam(entity, { section: params.beamSection, axis: params.beamAxis, orientation: params.beamOrientation });
    } else if (kind === 'plane_stress' || kind === 'plane_strain') {
      if (params.thickness === undefined || params.sourceFacesNear === undefined || params.sourceFacesNear.length === 0)
        return fail('FEA_PARAM_INVALID', `${kind} needs thickness and sourceFacesNear`, [entityId], ['thickness']);
      resolved = resolvePlaneStress(doc, entityId, kind, params.thickness, params.sourceFacesNear, kernel);
    } else
      resolved = resolveShell(
        doc,
        entityId,
        {
          ...(params.thickness !== undefined ? { thickness: params.thickness } : {}),
          ...(params.offset !== undefined ? { offset: params.offset } : {}),
          ...(params.maxThickness !== undefined ? { maxThickness: params.maxThickness } : {}),
          ...(params.angularTolDeg !== undefined ? { angularTolDeg: params.angularTolDeg } : {}),
          ...(params.midsurfaceMinCoverage !== undefined ? { minCoverage: params.midsurfaceMinCoverage } : {}),
          ...(params.compositePartId !== undefined ? { compositePartId: params.compositePartId } : {}),
          ...(params.laminateSectionId !== undefined ? { sectionId: params.laminateSectionId } : {}),
        },
        kernel,
      );
    if ('code' in resolved) return fail(resolved.code, resolved.message, [entityId], ['idealization']);
    const idealization: Idealization = resolved.idealization;
    const next: AnalysisCase = { ...analysisCase, parts: { ...analysisCase.parts, [entityId]: idealization } };
    const count = Object.keys(next.parts).length;
    return changed(
      withCase(doc, next),
      `set_part_idealization: '${entityId}' (${entity.kind}) is a ${kind} part of '${analysisId}' (${kind === 'solid' ? '' : `${resolved.note}; `}${count} part${count === 1 ? '' : 's'}).`,
      [analysisId],
    );
  },
});
