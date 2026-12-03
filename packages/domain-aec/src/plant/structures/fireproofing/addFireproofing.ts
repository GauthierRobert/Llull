/** `add_fireproofing` (FR-S3P-17): box / contour passive fire protection on steel members and vessel skirts / legs. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { nextId } from '@lib/id';
import { getBuilding } from '../../../building/model';
import { findProfile } from '../../../steel/profiles';
import { MEMBER_ROLES } from '../../../industrial/common/memberSupport';
import { refuseFireproofing } from './codes';
import { measureFireproofing } from './measure';
import {
  DEFAULT_FIREPROOFING_DENSITY_KG_M3,
  FIREPROOFING_CONDITIONS,
  FIREPROOFING_TYPES,
  getFireproofing,
  recordOfHost,
  withFireproofing,
  type FireproofingRecord,
} from './model';

const PROFILE_FAMILIES = ['IPE', 'HEA', 'HEB', 'UPN', 'C', 'SHS', 'RHS', 'CHS', 'L', 'FL', 'RD', 'WI', 'CAN'] as const;

/**
 * @affects plant.fireproofing.records (new record per host, or the existing record of a host replaced in place: same id)
 * @invariant quantities are not stored: they are derived from the host on read (fireproofing_takeoff, quantity_takeoff, member self-weight), so a moved / resized host re-derives them; a host has at most one record; ids are step-scoped (`fireproofing-<step>.<k>`)
 * @failure non-mm document -> FPR_UNITS_UNSUPPORTED; no ids and no matching member -> FPR_NO_TARGET; an id that is not a member / vessel with skirt or legs -> FPR_HOST_UNKNOWN; an explicit host with zoneTopMm at or below its base -> FPR_ZONE_EMPTY (nothing applied); rule-selected members entirely above the zone are skipped and listed (data.skipped); an empty rule -> FPR_NO_TARGET
 */
export const addFireproofing = defineCommand({
  name: 'add_fireproofing',
  description:
    'Add passive fire protection (fireproofing) to steel members and to the skirt / legs of a parametric vessel, by id (memberIds: member element ids such as "member-3", or vessel equipment ids: the skirt or legs are wrapped) and / or by rule (rule { profileFamily?, memberType? } selects every steel member of that section family and / or role; both given = union). ' +
    'type "box": a rectangular encasement (h + 2t) x (b + 2t) around the section; "contour": spray following the outline (outline perimeter x t + pi t^2, never more than the box). ' +
    'thicknessMm is t in mm. zoneTopMm limits the protection to elevations up to that world z in mm (grade = 0): a column 0..12000 with zoneTopMm 9000 is protected over 9000 mm; omit for the whole host. rating is a label such as "R120". ' +
    'condition "add" (default) = new protection, "retain" = existing protection that stays (counted apart in the takeoff, still adds weight). densityKgM3 defaults to 2400. A host that already has protection gets it replaced. With a rule, members entirely above zoneTopMm are skipped and listed in data.skipped (an explicit id there is refused). Contour on a section whose flange notch the spray would bridge, or on narrow legs, is measured as the box (data fallback "box"). ' +
    'Quantities (area = protection cross-section, volume, mass, surface) are derived from the host, join quantity_takeoff and the member self-weight of the steel design checks, and the IFC export writes an IfcCovering (WRAPPING). Mm documents only. Read them with fireproofing_takeoff.',
  params: z.object({
    memberIds: z.array(z.string()).max(10000).describe('Steel member element ids and / or vessel equipment ids to protect.').optional(),
    rule: z
      .object({
        profileFamily: z
          .enum(PROFILE_FAMILIES)
          .describe('Select members of this section family (IPE, HEA, HEB, UPN, C, SHS, RHS, CHS, L, FL, RD).')
          .optional(),
        memberType: z
          .enum([...MEMBER_ROLES] as [string, ...string[]])
          .describe('Select members of this role (column, beam, brace, ...).')
          .optional(),
      })
      .describe('Selection rule; every given key must match (family AND role).')
      .optional(),
    type: z.enum(FIREPROOFING_TYPES).describe('"box" = rectangular encasement, "contour" = spray following the section outline.'),
    thicknessMm: z.number().finite().positive().max(1000).describe('Protection thickness t, mm (> 0).'),
    rating: z.string().min(1).max(32).describe('Fire resistance rating label, e.g. "R60", "R120".').optional(),
    zoneTopMm: z.number().finite().describe('Highest protected elevation, world z in mm (grade = 0); absent = the whole host.').optional(),
    condition: z.enum(FIREPROOFING_CONDITIONS).describe('"add" (default) new, "retain" existing protection that stays.').optional(),
    densityKgM3: z.number().finite().positive().max(20000).describe('Density, kg/m3. Default 2400.').optional(),
    insideSkirt: z
      .boolean()
      .describe(
        'Vessel skirts only: also protect the INSIDE face of the skirt (API 2218 inside protection when the skirt openings exceed 610 mm). Default false.',
      )
      .optional(),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refuseFireproofing(doc, 'add_fireproofing', code, message, ids, paths);
    if (doc.units !== 'mm') return fail('FPR_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const building = getBuilding(doc);
    const { rule } = params;
    if (rule !== undefined && rule.profileFamily === undefined && rule.memberType === undefined)
      return fail('FPR_NO_TARGET', 'an empty rule selects nothing: give profileFamily and / or memberType', [], ['rule']);
    const byRule =
      rule === undefined
        ? []
        : Object.values(building.elements).flatMap((element) =>
            element.category === 'member' &&
            (rule.profileFamily === undefined || findProfile(element.profile)?.family === rule.profileFamily) &&
            (rule.memberType === undefined || element.role === rule.memberType)
              ? [element.id]
              : [],
          );
    const explicit = new Set(params.memberIds ?? []);
    const targets = [...new Set([...(params.memberIds ?? []), ...byRule])];
    const skipped: string[] = [];
    if (targets.length === 0) return fail('FPR_NO_TARGET', 'no member id given and the rule matches no member', [], ['memberIds', 'rule']);
    const slice = getFireproofing(doc);
    const records: FireproofingRecord[] = [];
    const reuse = new Map<string, string>();
    for (const hostId of targets) {
      const existing = recordOfHost(slice, hostId);
      const record: FireproofingRecord = {
        id: existing?.id ?? nextId('fireproofing'),
        hostId,
        type: params.type,
        thicknessMm: params.thicknessMm,
        ...(params.rating === undefined ? {} : { rating: params.rating }),
        ...(params.zoneTopMm === undefined ? {} : { zoneTopMm: params.zoneTopMm }),
        condition: params.condition ?? 'add',
        densityKgM3: params.densityKgM3 ?? DEFAULT_FIREPROOFING_DENSITY_KG_M3,
        ...(params.insideSkirt === true ? { insideSkirt: true } : {}),
      };
      const measured = measureFireproofing(doc, record);
      if (!measured.ok) return fail('FPR_HOST_UNKNOWN', measured.reason, [hostId], ['memberIds']);
      if (params.zoneTopMm !== undefined && measured.measure.fireproofedLengthMm <= 0) {
        if (!explicit.has(hostId)) {
          skipped.push(hostId);
          continue;
        }
        return fail('FPR_ZONE_EMPTY', `zoneTopMm ${params.zoneTopMm} leaves nothing of ${hostId} protected`, [hostId], ['zoneTopMm']);
      }
      if (existing !== undefined) reuse.set(hostId, existing.id);
      records.push(record);
    }
    if (records.length === 0)
      return fail('FPR_ZONE_EMPTY', `zoneTopMm ${params.zoneTopMm} leaves nothing of the rule-selected members protected`, skipped, [
        'zoneTopMm',
      ]);
    const next = {
      ...slice,
      records: { ...slice.records, ...Object.fromEntries(records.map((record) => [record.id, record])) },
      order: [...slice.order, ...records.filter((record) => !slice.order.includes(record.id)).map((record) => record.id)],
    };
    const document = withFireproofing(doc, next);
    const measures = records.flatMap((record) => {
      const measured = measureFireproofing(document, record);
      return measured.ok ? [measured.measure] : [];
    });
    const volume = measures.reduce((sum, measure) => sum + measure.volumeM3, 0);
    const mass = measures.reduce((sum, measure) => sum + measure.massKg, 0);
    return {
      document,
      summary: `Fireproofed ${records.length} host(s) (${records.map((record) => record.hostId).join(', ')}) with ${params.type} ${params.thicknessMm} mm${params.rating === undefined ? '' : ` ${params.rating}`}: ${volume.toFixed(4)} m3, ${mass.toFixed(1)} kg${reuse.size > 0 ? `; replaced ${reuse.size} existing record(s)` : ''}${skipped.length > 0 ? `; skipped ${skipped.length} rule-selected member(s) entirely above zoneTopMm (${skipped.join(', ')})` : ''}.`,
      affected: records.map((record) => record.id),
      data: { records: records.map((record) => record.id), members: measures, replaced: [...reuse.keys()], skipped },
    };
  },
});
