/** `add_assembly_connections` (FR-S3P-48, S3P-STR-04): shear clip angles, fin plates, gussets and splices at member ends by rule, with cope / cutback of a flush supported beam. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { nextId } from '@lib/id';
import type { Vec3 } from '@core/model/vectors';
import { dot3, sub3 } from '@lib/vec3';
import { refuseConnections } from './codes';
import {
  CONNECTION_KINDS,
  connectionSlot,
  getSteelConnections,
  steelConnectionsOf,
  withSteelConnections,
  type ConnectionKind,
  type SteelConnection,
} from './model';
import { endPoint, findNode, halfExtentAlong, memberGeos, nodeAgainst, type MemberGeo, type Node } from './nodes';
import { connectionRow, connectionTotals, derivedRows } from './rows';

type PlateKind = Exclude<ConnectionKind, 'frame'>;
const PLATE_KINDS = CONNECTION_KINDS.filter((kind): kind is PlateKind => kind !== 'frame');
const COLLINEAR = Math.cos((5 * Math.PI) / 180);
const LEVEL = Math.sin((5 * Math.PI) / 180);
const BEARING_REASON = 'a column ending on a level member is a bearing joint (cap / base plate), not in the rule table';
const HEAD_REASON = 'collinear level beams meeting on a column head bear on its cap plate (bearing joint), not a splice';

/** The kind the rule picks at a node: brace -> gusset, a column ending on a level member -> none (bearing), collinear end-to-end -> splice, else shear clip. */
function ruleKind(geo: MemberGeo, node: Node): PlateKind | null {
  if (geo.member.role === 'brace') return 'gusset';
  if (geo.member.role === 'column' && Math.abs(geo.d[2]) >= COLLINEAR && Math.abs(node.support.d[2]) <= LEVEL) return null;
  const collinear = Math.abs(dot3(geo.d, node.support.d)) >= COLLINEAR;
  const onSupportEnd =
    dot3(node.axisPoint, node.support.d) <= dot3(node.support.start, node.support.d) + 1 ||
    dot3(node.axisPoint, node.support.d) >= dot3(node.support.end, node.support.d) - 1;
  return collinear && onSupportEnd ? 'splice' : 'shear_clip';
}

const hypot2 = (d: Vec3): number => Math.hypot(d[0], d[1]);

/** The upper end of every vertical column (role column, within 5 degrees of vertical). */
const columnHeads = (geos: ReadonlyMap<string, MemberGeo>): Array<{ column: MemberGeo; head: Vec3 }> =>
  [...geos.values()]
    .filter((geo) => geo.member.role === 'column' && Math.abs(geo.d[2]) >= COLLINEAR)
    .map((column) => ({ column, head: column.end[2] >= column.start[2] ? column.end : column.start }));

/**
 * The column under the joint of level beam `geo` at `end`: its axis under the joint point, along the beam within the column half section + `tolerance` and
 * across it within the beam half width + `tolerance`, coming up from below the beam underside and reaching at least the underside (within `tolerance`).
 * `bearing`: its head stops at or below the beam axis (within `tolerance`; centreline models), so the beams sit on its cap plate; otherwise it runs on to
 * the top of steel and the beams frame into its sides. Measured from the joint point on the unclamped beam line, so both beams of a collinear joint agree.
 */
function columnAtJoint(
  heads: ReadonlyArray<{ column: MemberGeo; head: Vec3 }>,
  geo: MemberGeo,
  end: 'start' | 'end',
  tolerance: number,
): { column: MemberGeo; bearing: boolean } | null {
  if (Math.abs(geo.d[2]) > LEVEL) return null;
  const point = endPoint(geo, end);
  const across: Vec3 = [-geo.d[1] / hypot2(geo.d), geo.d[0] / hypot2(geo.d), 0];
  const halfDepth = halfExtentAlong(geo, [0, 0, 1]);
  for (const { column, head } of heads) {
    const offset = sub3(head, point);
    const foot = Math.min(column.start[2], column.end[2]) - point[2];
    if (
      Math.abs(dot3(offset, geo.d)) <= halfExtentAlong(column, geo.d) + tolerance &&
      Math.abs(dot3(offset, across)) <= halfExtentAlong(geo, across) + tolerance &&
      offset[2] >= -halfDepth - tolerance &&
      foot < -halfDepth
    )
      return { column, bearing: offset[2] <= tolerance };
  }
  return null;
}

/** Why `kind` does not suit the node, or null. */
function unsuitable(kind: PlateKind, geo: MemberGeo, node: Node): string | null {
  const collinear = Math.abs(dot3(geo.d, node.support.d)) >= COLLINEAR;
  if (kind === 'splice') return collinear ? null : 'a splice joins collinear members';
  return collinear ? `${kind} needs a member framing into another, these are collinear (use splice)` : null;
}

/**
 * @affects plant.steelConnections.connections (one assembly record per member end connected; an end that already has an assembly record gets it replaced, same id; frame records are separate)
 * @invariant node = a member end within toleranceMm of another member section surface; the rule picks brace -> gusset, a column (role column, within 5 degrees of vertical) ending on a level member -> nothing (a bearing joint: cap / base plate, skipped and listed), collinear end-to-end -> splice, except where level beams meet over a column coming up from below: its head between the beam underside and the beam axis -> nothing (bearing on its cap plate, skipped and listed), the column running on above the axis -> a shear clip of each beam to the column, else shear_clip, or `kind` forces one (unsuitable nodes are skipped and listed); sizes come from the rule table (indicative detailing, not a design check); a flush supported beam (top within 15 mm) gets a cope; ids are step-scoped (`steelcon-<step>.<k>`)
 * @failure non-mm -> SCN_UNITS_UNSUPPORTED; unknown member -> SCN_MEMBER_UNKNOWN; no members -> SCN_NO_MEMBER; no member end at a node -> SCN_NO_NODE; every node unsuitable for `kind`, or under auto every node a bearing joint -> SCN_KIND_UNSUITABLE (nothing applied)
 */
export const addAssemblyConnections = defineCommand({
  name: 'add_assembly_connections',
  description:
    'Detail steel assembly connections by rule at member ends that frame into another member (autoconnect by tolerance: a member end within toleranceMm of another member section, default 25 mm; memberIds default = every steel member). ' +
    'kind "auto" (default) picks by rule: a brace -> "gusset" plate; a column (role column) ending on a level member -> none (a bearing joint: cap / base plate, not in the rule table; listed in data.skipped); a member continuing a collinear member end to end -> "splice" (flange + web plates), except where level beams meet over a column coming up from below: a head between the beam underside and the beam axis -> none, both bear on its cap plate (listed in data.skipped); a column running on above the beam axis -> each beam gets a "shear_clip" to the column; any other member -> "shear_clip" (pair of clip angles); or force "shear_clip" / "fin_plate" / "gusset" / "splice" (nodes it does not suit are skipped and listed). ' +
    'A supported I beam whose top is flush with its support (within 15 mm) gets a cope (top flange cutback): data gives its depth, length and the removed mass. Plate, angle, bolt (M20 default) and weld quantities come from an indicative rule table (llull default detailing, NOT a connection design check) and join quantity_takeoff. ' +
    'A member end that already has an assembly connection gets it replaced (a frame connection of the same end is kept: they are independent). Connections store their inputs; plates, bolts, cope and the derived bodies (display mesh, clash bodies, IfcPlate) are re-derived from the members whenever they change. Read them with steel_connection_takeoff. Mm documents only.',
  params: z.object({
    memberIds: z
      .array(z.string())
      .max(10000)
      .describe('Steel member ids whose ends are connected. Default: every steel member.')
      .optional(),
    supportIds: z.array(z.string()).max(10000).describe('Only these members may be supports. Default: any other member.').optional(),
    kind: z
      .enum(['auto', ...PLATE_KINDS])
      .describe('"auto" (default) by rule, or force shear_clip, fin_plate, gusset or splice.')
      .optional(),
    toleranceMm: z
      .number()
      .finite()
      .min(0)
      .max(1000)
      .describe('A member end connects when it is within this distance of the support section surface, mm. Default 25.')
      .optional(),
    boltDiameterMm: z.number().finite().positive().max(80).describe('Bolt diameter, mm. Default 20 (M20).').optional(),
    cope: z.boolean().describe('Cope a flush supported I beam (default true).').optional(),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refuseConnections(doc, 'add_assembly_connections', code, message, ids, paths);
    if (doc.units !== 'mm') return fail('SCN_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const geos = memberGeos(doc);
    if (geos.size === 0) return fail('SCN_NO_MEMBER', 'the document has no steel member');
    const unknown = [...(params.memberIds ?? []), ...(params.supportIds ?? [])].filter((id) => !geos.has(id));
    if (unknown.length > 0) return fail('SCN_MEMBER_UNKNOWN', `no steel member ${unknown.join(', ')}`, unknown, ['memberIds']);
    const slice = getSteelConnections(doc);
    const existing = new Map(steelConnectionsOf(slice).map((connection) => [connectionSlot(connection), connection]));
    const tolerance = params.toleranceMm ?? 25;
    const only = params.supportIds === undefined ? undefined : new Set(params.supportIds);
    const selected = [...new Set(params.memberIds ?? [...geos.keys()])];
    const selection = new Set(selected);
    const heads = columnHeads(geos);
    const records: SteelConnection[] = [];
    const skipped: Array<{ memberId: string; end: string; reason: string }> = [];
    let nodes = 0;
    for (const id of selected) {
      const geo = geos.get(id) as MemberGeo;
      for (const end of ['start', 'end'] as const) {
        const node = findNode(geos, geo, end, tolerance, only);
        if (node === null) continue;
        nodes += 1;
        const requested = params.kind ?? 'auto';
        const ruled = requested === 'auto' ? ruleKind(geo, node) : requested;
        const joint = ruled === 'splice' && requested === 'auto' ? columnAtJoint(heads, geo, end, tolerance) : null;
        const through = joint !== null && !joint.bearing && (only === undefined || only.has(joint.column.id)) ? joint.column : null;
        const kind = joint?.bearing === true ? null : through !== null ? 'shear_clip' : ruled;
        if (kind === null) {
          skipped.push({ memberId: id, end, reason: ruled === null ? BEARING_REASON : HEAD_REASON });
          continue;
        }
        const framed = through === null ? node : nodeAgainst(geo, end, through);
        const partner = geos.get(node.support.id) as MemberGeo;
        if (
          kind === 'splice' &&
          geo.id > node.support.id &&
          selection.has(node.support.id) &&
          (['start', 'end'] as const).some((partnerEnd) => findNode(geos, partner, partnerEnd, tolerance, new Set([geo.id])) !== null)
        )
          continue;
        const reason = unsuitable(kind, geo, framed);
        if (reason !== null) {
          skipped.push({ memberId: id, end, reason });
          continue;
        }
        const slot = connectionSlot({ kind, memberId: id, end });
        records.push({
          id: existing.get(slot)?.id ?? nextId('steelcon'),
          kind,
          memberId: id,
          end,
          supportId: framed.support.id,
          ...(params.boltDiameterMm === undefined ? {} : { boltDiameterMm: params.boltDiameterMm }),
          ...(params.cope === false ? { cope: false } : {}),
        });
      }
    }
    if (nodes === 0) return fail('SCN_NO_NODE', `no member end lies within ${tolerance} mm of another member`, selected, ['toleranceMm']);
    if (records.length === 0)
      return fail(
        'SCN_KIND_UNSUITABLE',
        skipped.length > 0
          ? skipped.map((entry) => `${entry.memberId} ${entry.end}: ${entry.reason}`).join('; ')
          : 'every node of the selection is a splice already made by its lower-id partner: select that member (or both) too',
        selected,
        ['kind'],
      );
    const document = withSteelConnections(doc, {
      ...slice,
      connections: { ...slice.connections, ...Object.fromEntries(records.map((record) => [record.id, record])) },
      order: [...slice.order, ...records.filter((record) => !slice.order.includes(record.id)).map((record) => record.id)],
    });
    const rows = derivedRows(document, records);
    const totals = connectionTotals(rows);
    return {
      document,
      summary: `Detailed ${records.length} connection(s): ${Object.entries(totals.byKind)
        .map(([kind, n]) => `${n} ${kind}`)
        .join(
          ', ',
        )}; ${totals.bolts} bolts, ${totals.massKg.toFixed(1)} kg of plate / angle${totals.copeRemovedKg > 0 ? `, cope removes ${totals.copeRemovedKg.toFixed(2)} kg` : ''}${skipped.length > 0 ? `; skipped ${skipped.length} node(s): ${skipped.map((entry) => `${entry.memberId} ${entry.end}`).join(', ')}` : ''}.`,
      affected: records.map((record) => record.id),
      data: { connections: rows.map((row) => connectionRow(row)), skipped, totals },
    };
  },
});
