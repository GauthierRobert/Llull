/** `create_openings_from_provisions` (FR-SVC-15): cut the approved provisions into their hosts. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { ExecutionContext } from '@core/commands/types';
import type { Vec3 } from '@core/model/vectors';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { dot3, scale3, sub3 } from '@lib/vec3';
import { pointInPolygon } from '@lib/polygon';
import { triangulatePolygon } from '@lib/triangulate';
import { memberFullBox } from '../../../industrial/clash/clashBoxes';
import { gratingHolesOf, memberHolesOf, toPanelFrame } from '../../../steel/hostOpenings';
import { findProfile } from '../../../steel/profiles';
import { getBuilding } from '../../../building/model';
import { own } from '../../shared/own';
import { refusePenetrations } from '../codes';
import { findCrossings, matchProvisions, type Crossing } from '../crossings';
import { planFootprint, sectionOutline } from '../geometry';
import { getPenetrations, provisionsOf, withPenetrations, type Provision, type Realization } from '../model';
import { provisionRow } from './rows';

/** Cuts the wall of `crossing` with a rectangular opening (a window element with material "void") that holds the void; the element id, or why it was refused. */
function cutWallOpening(
  doc: CadDocument,
  provision: Provision,
  crossing: Crossing,
  ctx: ExecutionContext | undefined,
): { document: CadDocument; elementId: string } | string {
  const wall = getBuilding(doc).elements[provision.hostId];
  const level = wall?.category === 'wall' ? getBuilding(doc).levels[wall.levelId] : undefined;
  if (wall?.category !== 'wall' || level === undefined) return 'the wall is gone';
  const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
  const unit: Vec3 = [(wall.end[0] - wall.start[0]) / length, (wall.end[1] - wall.start[1]) / length, 0];
  const outline = [crossing.entry, crossing.exit].flatMap((end) =>
    sectionOutline(end, crossing.u, crossing.v, provision.shape, provision.sizeMm[0] / 2, provision.sizeMm[1] / 2, 0, true),
  );
  const alongs = outline.map((point) => dot3(sub3(point, [wall.start[0], wall.start[1], 0]), unit));
  const zs = outline.map((point) => point[2]);
  const [low, high] = [minOf(alongs), maxOf(alongs)];
  const bottom = level.elevation + wall.baseOffset;
  const result = execute(
    doc,
    'add_window',
    {
      wallId: wall.id,
      offset: (low + high) / 2,
      width: high - low,
      height: maxOf(zs) - minOf(zs),
      sillHeight: minOf(zs) - bottom,
      material: 'void',
    },
    ctx,
  );
  const added = Object.keys(getBuilding(result.document).elements).filter((id) => !Object.hasOwn(getBuilding(doc).elements, id));
  return result.rejected === true || added.length === 0 ? result.summary : { document: result.document, elementId: added[0] as string };
}

/** The web hole of a member for `provision` (member frame), a refusal text, or a record when the section has no web (hollow sections). */
function memberRealization(doc: CadDocument, provision: Provision, crossing: Crossing): Realization | string {
  const building = getBuilding(doc);
  const member = building.elements[provision.hostId];
  const profile = member?.category === 'member' ? findProfile(member.profile) : undefined;
  const box = member?.category === 'member' ? memberFullBox(doc, building, member) : null;
  if (box === null || profile === undefined) return 'the member is gone';
  if (profile.shape !== 'I' || profile.taper !== undefined) return { kind: 'record', hostId: provision.hostId };
  if (Math.abs(dot3(crossing.axis, box.axes[0])) < 0.85)
    return 'the service does not cross the web: its axis is more than about 30 degrees off the web normal';
  const origin = sub3(box.center, scale3(box.axes[2], box.half[2]));
  const outline = [crossing.entry, crossing.exit].flatMap((end) =>
    sectionOutline(end, crossing.u, crossing.v, provision.shape, provision.sizeMm[0] / 2, provision.sizeMm[1] / 2, 0, true),
  );
  const alongs = outline.map((point) => dot3(sub3(point, origin), box.axes[2]));
  const acrosses = outline.map((point) => dot3(sub3(point, box.center), box.axes[1]));
  const [a0, a1, c0, c1] = [minOf(alongs), maxOf(alongs), minOf(acrosses), maxOf(acrosses)];
  const web = profile.h / 2 - profile.tf;
  if (c0 < -web || c1 > web)
    return `the void (${(c1 - c0).toFixed(0)} mm deep) does not fit the web of ${profile.name} (clear depth ${(2 * web).toFixed(0)} mm)`;
  if (a0 < 0 || a1 > box.half[2] * 2) return 'the void runs past the end of the member';
  const taken = memberHolesOf(doc, provision.hostId).find(
    (hole) => a0 < hole.alongMm + hole.widthMm / 2 && a1 > hole.alongMm - hole.widthMm / 2,
  );
  if (taken !== undefined) return 'the void overlaps another web hole of this member';
  return {
    kind: 'member_opening',
    hostId: provision.hostId,
    hole: { alongMm: (a0 + a1) / 2, acrossMm: (c0 + c1) / 2, widthMm: a1 - a0, heightMm: c1 - c0, round: provision.shape === 'round' },
  };
}

/** The plan opening of a grating panel for `provision`, or a refusal text. */
function gratingRealization(doc: CadDocument, provision: Provision, crossing: Crossing): Realization | string {
  const grating = getBuilding(doc).elements[provision.hostId];
  if (grating?.category !== 'grating') return 'the grating is gone';
  const outline = planFootprint(
    crossing.entry,
    crossing.exit,
    crossing.u,
    crossing.v,
    provision.shape,
    provision.sizeMm[0] / 2,
    provision.sizeMm[1] / 2,
    0,
    true,
  );
  if (!outline.every((point) => pointInPolygon(point, grating.boundary))) return 'the opening is not inside the grating panel';
  const holes = gratingHolesOf(doc, provision.hostId);
  if (holes.some((hole) => hole.some((point) => pointInPolygon(point, outline)) || outline.some((point) => pointInPolygon(point, hole))))
    return 'the opening overlaps another opening of this grating';
  if (!triangulatePolygon(grating.boundary, [...holes, outline]).complete) return 'the panel with this opening cannot be meshed';
  return { kind: 'grating_opening', hostId: provision.hostId, outline: toPanelFrame(grating, outline) };
}

/**
 * @affects building slabs[].openings (a real opening per provision on a slab, composed through add_slab_opening) and walls (a rectangular window-type opening with material void, composed through add_window, that cuts the wall mesh), systems.penetrations.provisions[].realized (frozen from then on)
 * @invariant only approved provisions (or requested ones with includeRequested) that are not yet realized and still have a crossing are cut; the opening is the plan hull of the void (inner size) at the slab faces, a round void a 24-gon circumscribing the circle; a grating panel gets a plan opening in its evaluated mesh, a member with an I section a web hole (in the member frame, re-derived with the member: mesh, clash boxes and crossing check honour it), other sections a realization RECORD; partial results are applied, refused ones are listed
 * @failure non-mm -> PEN_UNITS_UNSUPPORTED; unknown id -> PEN_PROVISION_UNKNOWN; nothing approved to cut -> PEN_NOT_APPROVED; every cut refused by the host -> PEN_OPENING_REFUSED
 */
export const createOpeningsFromProvisions = defineCommand({
  name: 'create_openings_from_provisions',
  description:
    'Cut the approved provisions (set_provision_status approved) into their hosts. On a SLAB each provision becomes a real opening (add_slab_opening, composed): the plan outline of the void (inner diameter / width x height, a round void as a 24-sided polygon around the circle) at the slab faces, so the crossing is then "opened" and drops out of check_penetrations / check_clashes. ' +
    'On a WALL the provision becomes a rectangular opening (add_window, material "void") that cuts the wall mesh, bounding the void; on a GRATING it becomes a plan opening of the panel mesh, on an I-section steel MEMBER a web hole (round or rectangular, in the member frame, when the service crosses the web within about 30 degrees of its normal and the void fits the web) that cuts the member mesh and its clash boxes; other sections get a RECORD. A realized provision is frozen: moving the service afterwards makes it stale (SVC_PROVISION_STALE), it does not follow. Provisions already realized, or whose service no longer crosses the host (orphans), are skipped; an opening the slab refuses (outside the slab, touching an edge or another opening) is listed and the others still apply. ' +
    'provisionIds default = every approved provision; includeRequested also cuts requested ones. Mm documents only.',
  params: z.object({
    provisionIds: z.array(z.string()).max(10000).describe('Provision ids to cut. Default: every approved provision.').optional(),
    includeRequested: z.boolean().describe('Also cut provisions still in status "requested". Default false.').optional(),
  }),
  run: (doc, params, ctx): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refusePenetrations(doc, 'create_openings_from_provisions', code, message, ids, paths);
    if (doc.units !== 'mm') return fail('PEN_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const slice = getPenetrations(doc);
    const unknown = (params.provisionIds ?? []).filter((id) => own(slice.provisions, id) === undefined);
    if (unknown.length > 0) return fail('PEN_PROVISION_UNKNOWN', `no provision ${unknown.join(', ')}`, unknown, ['provisionIds']);
    const cuttable = (provision: Provision): boolean =>
      provision.realized === undefined &&
      (provision.status === 'approved' || (params.includeRequested === true && provision.status === 'requested'));
    const chosen = provisionsOf(slice).filter(
      (provision) => (params.provisionIds === undefined || params.provisionIds.includes(provision.id)) && cuttable(provision),
    );
    if (chosen.length === 0) return fail('PEN_NOT_APPROVED', 'no approved, unrealized provision to cut', params.provisionIds ?? []);
    const found = findCrossings(doc, ctx?.spatialIndex);
    const matched = matchProvisions(found.crossings, chosen);
    const crossingOf = new Map(
      [...matched].map(([key, provision]) => [provision.id, found.crossings.find((crossing) => crossing.key === key)]),
    );
    let current: CadDocument = doc;
    const realized = new Map<string, NonNullable<Provision['realized']>>();
    const refused: string[] = [];
    for (const provision of chosen) {
      const crossing = crossingOf.get(provision.id);
      if (crossing === undefined) {
        refused.push(`${provision.id}: no crossing (orphan)`);
        continue;
      }
      if (crossing.hostKind === 'wall') {
        const cut = cutWallOpening(current, provision, crossing, ctx);
        if (typeof cut === 'string') {
          refused.push(`${provision.id}: ${cut}`);
          continue;
        }
        current = cut.document;
        realized.set(provision.id, { kind: 'wall_opening', hostId: provision.hostId, elementId: cut.elementId });
        continue;
      }
      if (crossing.hostKind === 'member' || crossing.hostKind === 'grating') {
        const cut =
          crossing.hostKind === 'member'
            ? memberRealization(current, provision, crossing)
            : gratingRealization(current, provision, crossing);
        if (typeof cut === 'string') {
          refused.push(`${provision.id}: ${cut}`);
          continue;
        }
        realized.set(provision.id, cut);
        current = withPenetrations(current, {
          ...getPenetrations(current),
          provisions: { ...getPenetrations(current).provisions, [provision.id]: { ...provision, realized: cut } },
        });
        continue;
      }
      if (crossing.hostKind !== 'slab') {
        realized.set(provision.id, { kind: 'record', hostId: provision.hostId });
        continue;
      }
      const outline = planFootprint(
        crossing.entry,
        crossing.exit,
        crossing.u,
        crossing.v,
        provision.shape,
        provision.sizeMm[0] / 2,
        provision.sizeMm[1] / 2,
        0,
        true,
      );
      const result = execute(current, 'add_slab_opening', { slabId: provision.hostId, boundary: outline }, ctx);
      if (result.rejected === true || result.affected.length === 0) {
        refused.push(`${provision.id}: ${result.summary}`);
        continue;
      }
      current = result.document;
      realized.set(provision.id, { kind: 'slab_opening', hostId: provision.hostId, outline });
    }
    if (realized.size === 0)
      return fail(
        'PEN_OPENING_REFUSED',
        refused.join('; '),
        chosen.map((provision) => provision.id),
      );
    const base = getPenetrations(current);
    const provisions = { ...base.provisions };
    for (const [id, realization] of realized) {
      const provision = own(provisions, id);
      if (provision !== undefined) provisions[id] = { ...provision, realized: realization };
    }
    const ids = [...realized.keys()];
    const perKind: Record<string, number> = {};
    for (const realization of realized.values()) perKind[realization.kind] = (perKind[realization.kind] ?? 0) + 1;
    const labels: Record<string, string> = {
      slab_opening: 'slab opening(s)',
      wall_opening: 'wall opening(s)',
      grating_opening: 'grating opening(s)',
      member_opening: 'member web hole(s)',
      record: 'record(s) (no cut: hollow section)',
    };
    const hosts = [
      ...new Set([...realized.values()].filter((realization) => realization.kind !== 'record').map((realization) => realization.hostId)),
    ];
    return {
      document: withPenetrations(current, { ...base, provisions }),
      summary: `Cut ${Object.entries(perKind)
        .map(([kind, n]) => `${n} ${labels[kind]}`)
        .join(', ')} for ${ids.join(', ')}${refused.length > 0 ? `; not cut: ${refused.join('; ')}` : ''}.`,
      affected: [...ids, ...hosts],
      data: { realized: ids.map((id) => provisionRow(own(provisions, id) as Provision)), refused },
    };
  },
});
