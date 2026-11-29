import { idOrNext } from '../../lib/explicitId';
import type { CadDocument, Vec2, Vec3 } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, vec3, z } from '../schema';
import { failer } from '../noop';
import { centroid3, distance3, dot3, sub3 } from '../../lib/vec3';
import { newEntity } from '../entity/newEntity';
import { DEFAULT_SOLID_COLOR, commitSolid, existingLayerOrDefault, solidStyleFields, explicitIdTaken } from './shared';
import { sketchLoop } from './sketchCurves';
import { allNurbsCurves, exactLoft } from './loftExact';
import { advancedLoft, loftAdvancedFields, needsAdvancedLoft, sectionCurvesOf } from './loftAdvanced';
import { polygonLoftRings, polygonSectionsOf, vertexCountMismatch } from './loftPolygon';
import { rejectSelfIntersectingProfile } from './profileCheck';
import { type SectionSpec, sectionSpecFields, specPolygon } from './sectionSpecs';
import { alignRing, resampleRing } from '../../geometry/sectionRing';
import { ringNormal } from '../../geometry/skin';
import { planeToWorld } from '../../geometry/workPlane';

const MAX_LOFT_SECTIONS = 200;

/** A section placed in 3D: its plane polygon plus the plane's origin and Euler rotation. */
interface PlacedSection {
  readonly polygon: Vec2[];
  readonly origin: Vec3;
  readonly rotation: Vec3;
}

type InlineSection = SectionSpec & { center: Vec3; rotation?: Vec3 | undefined };

function placedSections(
  doc: CadDocument,
  sectionIds: readonly string[] | undefined,
  sections: readonly InlineSection[] | undefined,
): PlacedSection[] | string {
  if ((sectionIds === undefined) === (sections === undefined)) return 'give exactly one of sectionIds or sections';
  const count = (sectionIds ?? sections ?? []).length;
  if (count < 2 || count > MAX_LOFT_SECTIONS) return `a loft needs 2..${MAX_LOFT_SECTIONS} sections (got ${count})`;
  const placed: PlacedSection[] = [];
  for (let i = 0; i < count; i++) {
    if (sectionIds !== undefined) {
      const loop = sketchLoop(doc, [sectionIds[i] as string]);
      if (typeof loop === 'string') return `section ${i}: ${loop}`;
      placed.push({ polygon: loop.profile, origin: loop.origin, rotation: loop.rotation });
      continue;
    }
    const spec = (sections as readonly InlineSection[])[i] as InlineSection;
    const polygon = specPolygon(doc, spec);
    if (typeof polygon === 'string') return `section ${i}: ${polygon}`;
    placed.push({ polygon, origin: spec.center, rotation: spec.rotation ?? [0, 0, 0] });
  }
  return placed;
}

/**
 * World rings: resampled, wound counter-clockwise about the direction of travel and cyclically
 * aligned to their predecessor (no twist); or an error message.
 */
function loftRingsOf(placed: readonly PlacedSection[]): Vec3[][] | string {
  const raw = placed.map(({ polygon, origin, rotation }) => resampleRing(polygon).map((local) => planeToWorld(origin, rotation, local)));
  const centres = raw.map((ring) => centroid3(ring));
  for (let i = 1; i < centres.length; i++) {
    if (distance3(centres[i] as Vec3, centres[i - 1] as Vec3) < 1e-6)
      return `sections ${i - 1} and ${i} share the same centre; space them along the loft`;
  }
  const rings: Vec3[][] = [];
  raw.forEach((ring, i) => {
    const ahead = centres[Math.min(i + 1, centres.length - 1)] as Vec3;
    const behind = centres[Math.max(i - 1, 0)] as Vec3;
    const travel = sub3(ahead, behind);
    const oriented = dot3(ringNormal(ring), travel) >= 0 ? ring : [ring[0] as Vec3, ...ring.slice(1).reverse()];
    const previous = rings[i - 1];
    rings.push(previous === undefined ? oriented : alignRing(oriented, previous));
  });
  return rings;
}

/** PROFILE_SELF_INTERSECTING refusal for the first polygon section (sketch or inline) that crosses or touches itself; sections that are not polygons are skipped. */
function sectionTangle(
  doc: CadDocument,
  sectionIds: readonly string[] | undefined,
  sections: readonly InlineSection[] | undefined,
): CommandResult | null {
  if ((sectionIds === undefined) === (sections === undefined)) return null;
  const count = (sectionIds ?? sections ?? []).length;
  if (count < 2 || count > MAX_LOFT_SECTIONS) return null;
  for (let i = 0; i < count; i++) {
    const polygon =
      sectionIds !== undefined
        ? sketchLoop(doc, [sectionIds[i] as string])
        : { profile: specPolygon(doc, (sections as readonly InlineSection[])[i] as InlineSection) };
    const profile = typeof polygon === 'string' ? polygon : polygon.profile;
    if (typeof profile === 'string') continue;
    const found = rejectSelfIntersectingProfile(
      doc,
      'loft_sections',
      profile,
      `sections[${i}]`,
      sectionIds === undefined ? [] : [sectionIds[i] as string],
    );
    if (found) return found;
  }
  return null;
}

/**
 * @affects creates 1 loft entity positioned at the first section's centre
 * @invariant >= 2 sections with distinct centres; rings share point count, winding and start
 * @invariant ruled with every section a polygon of the SAME vertex count -> the vertices are kept (polygon: true), paired by index after seam alignment
 * @invariant ruled polygon sections of DIFFERENT vertex counts -> resampled as before (replay of old histories), summary warns LOFT_VERTEX_COUNT
 * @failure a polygon section (sketch or inline points) crossing or touching itself -> PROFILE_SELF_INTERSECTING
 * @failure fewer than 2 / ambiguous / invalid sections, coincident centres, duplicate id -> no-op
 */
export const loftSections = defineCommand({
  name: 'loft_sections',
  description:
    'Loft a solid through 2+ cross-sections placed in 3D, in order: transitions such as round-to-square ' +
    'ducts, tapered and flattened bike tubes, bottle and nozzle bodies, boat hulls, aero fairings. ' +
    'Right-handed world frame, +Z up. Give either `sectionIds` (closed 2D sketches: circle, ellipse, ' +
    'rectangle, closed polyline or spline; each placed by its own work-plane position and rotation) or ' +
    'inline `sections` (each a center [x, y, z], optional plane rotation (Euler XYZ radians, [0,0,0] = ' +
    'an XY-plane section), and one of radius, radiusX+radiusY, section points or sectionId). ' +
    'Sections are resampled to the same point count and aligned so the surface does not twist; ' +
    'ruled: false (default) blends smoothly through all sections, ruled: true joins neighbours with ' +
    'straight lines; with ruled: true and every section a polygon (inline `section` points, or a rectangle / closed-polyline sketch) the vertices are kept exactly (no ' +
    'resampling, planar or bilinear faces) and paired by index, so they need the SAME vertex count (with different counts the sections are resampled as in a plain ruled loft and the summary warns LOFT_VERTEX_COUNT). Kept exact for the OCC kernel and STEP export (B-spline skin through the sections). ' +
    'EXACT SECTIONS: when sectionIds are all nurbs_curve entities (create_nurbs_curve, interpolate_curve, airfoil_from_naca ...) every section ' +
    'is lofted as the curve it is - not resampled to 24 points, a sharp trailing edge stays sharp - and a straight edge closes an open ' +
    'curve; all curves need degree 1..3, no weights, the same number of knot spans and the same start point/orientation convention. ' +
    'A polygon section must be a simple loop: a self-crossing or self-touching one is refused with PROFILE_SELF_INTERSECTING.',
  params: z.object({
    sectionIds: z
      .array(z.string())
      .describe('Ids of closed 2D sketches, in loft order, each in its own (parallel or tilted) plane.')
      .optional(),
    sections: z
      .array(
        z.object({
          center: vec3('Section plane origin [x, y, z] in world coordinates.'),
          rotation: vec3('Section plane rotation, Euler XYZ radians; [0, 0, 0] lays the section in the XY plane.').optional(),
          ...sectionSpecFields,
        }),
      )
      .describe('Inline sections in loft order (alternative to sectionIds).')
      .optional(),
    ruled: z
      .boolean()
      .describe(
        'true: straight lines between neighbouring sections (polygon sections keep their vertices exactly: needs equal vertex counts; otherwise resampled with a LOFT_VERTEX_COUNT warning); false (default): smooth blend.',
      )
      .optional(),
    ...loftAdvancedFields,
    ...solidStyleFields(),
  }),
  run: (doc, params): CommandResult => {
    const { sectionIds, sections, ruled = false, layerId, color = DEFAULT_SOLID_COLOR, id: explicitId } = params;
    const fail = failer(doc, 'loft_sections');
    if (explicitIdTaken(doc, explicitId)) return fail(`entity id "${explicitId}" already exists`);
    if (needsAdvancedLoft(doc, params, sectionIds)) {
      if ((sectionIds === undefined) === (sections === undefined)) return fail('give exactly one of sectionIds or sections');
      const count = (sectionIds ?? sections ?? []).length;
      if (count < 2 || count > MAX_LOFT_SECTIONS) return fail(`a loft needs 2..${MAX_LOFT_SECTIONS} sections (got ${count})`);
      const curves = sectionCurvesOf(doc, sectionIds, sections);
      if (typeof curves === 'string') return fail(curves);
      const advancedTangle = sectionTangle(doc, sectionIds, sections);
      if (advancedTangle) return advancedTangle;
      return advancedLoft(doc, params, curves, { layerId, color, id: explicitId });
    }
    if (sectionIds !== undefined && sections === undefined && allNurbsCurves(doc, sectionIds))
      return exactLoft(doc, sectionIds, ruled, { layerId, color, id: explicitId }, MAX_LOFT_SECTIONS);
    const tangled = sectionTangle(doc, sectionIds, sections);
    if (tangled) return tangled;
    const candidates = ruled ? polygonSectionsOf(doc, sectionIds, sections, MAX_LOFT_SECTIONS) : null;
    const mismatch = candidates === null ? null : vertexCountMismatch(candidates);
    const polygons = mismatch === null ? candidates : null;
    const placed = polygons === null ? placedSections(doc, sectionIds, sections) : null;
    if (typeof placed === 'string') return fail(placed);
    const world = polygons !== null ? polygonLoftRings(polygons) : loftRingsOf(placed as PlacedSection[]);
    if (typeof world === 'string') return fail(world);
    const origin = centroid3(world[0] as Vec3[]);
    const rings = world.map((ring) => ring.map((p) => sub3(p, origin)));
    const id = idOrNext(explicitId, 'loft');
    const entity = newEntity('loft', id, { rings, ruled, ...(polygons === null ? {} : { polygon: true as const }) }, origin, color, {
      layerId: existingLayerOrDefault(doc, layerId),
    });
    const span = distance3(origin, centroid3(world[world.length - 1] as Vec3[]));
    return commitSolid(
      doc,
      entity,
      `loft_sections: created ${polygons !== null ? 'exact ruled polygon' : ruled ? 'ruled' : 'smooth'} loft "${id}" through ${rings.length} sections (first-to-last centre ${span.toFixed(3)})` +
        (mismatch === null
          ? ''
          : `; warning LOFT_VERTEX_COUNT: section ${mismatch.index} has ${mismatch.count} vertices, section 0 has ${mismatch.expected}, so the sections were resampled (vertices not kept); give every polygon section the same vertex count for an exact polygon loft`),
    );
  },
});
