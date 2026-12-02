/** `add_assembly_connections` (FR-S3P-48, S3P-STR-04): shear clip angles, fin plates, gussets and splices at member ends by rule, with cope / cutback of a flush supported beam. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { nextId } from '@lib/id';
import { dot3 } from '@lib/vec3';
import { refuseConnections } from './codes';
import {
  CONNECTION_KINDS,
  getSteelConnections,
  steelConnectionsOf,
  withSteelConnections,
  type ConnectionKind,
  type SteelConnection,
} from './model';
import { endPoint, findNode, halfExtentAlong, memberGeos, type MemberGeo, type Node } from './nodes';
import { DEFAULT_BOLT_DIAMETER_MM, FLUSH_TOLERANCE_MM, copeFor, sizeConnection } from './rules';
import { connectionRow, connectionTotals } from './rows';

type PlateKind = Exclude<ConnectionKind, 'frame'>;
const PLATE_KINDS = CONNECTION_KINDS.filter((kind): kind is PlateKind => kind !== 'frame');
const COLLINEAR = Math.cos((5 * Math.PI) / 180);

/** The kind the rule picks at a node: brace -> gusset, collinear end-to-end -> splice, else shear clip. */
function ruleKind(geo: MemberGeo, node: Node): PlateKind {
  if (geo.member.role === 'brace') return 'gusset';
  const collinear = Math.abs(dot3(geo.d, node.support.d)) >= COLLINEAR;
  const onSupportEnd =
    dot3(node.axisPoint, node.support.d) <= dot3(node.support.start, node.support.d) + 1 ||
    dot3(node.axisPoint, node.support.d) >= dot3(node.support.end, node.support.d) - 1;
  return collinear && onSupportEnd ? 'splice' : 'shear_clip';
}

/** Why `kind` does not suit the node, or null. */
function unsuitable(kind: PlateKind, geo: MemberGeo, node: Node): string | null {
  const collinear = Math.abs(dot3(geo.d, node.support.d)) >= COLLINEAR;
  if (kind === 'splice') return collinear ? null : 'a splice joins collinear members';
  return collinear ? `${kind} needs a member framing into another, these are collinear (use splice)` : null;
}

const flush = (geo: MemberGeo, end: 'start' | 'end', node: Node): boolean => {
  if (Math.abs(node.support.d[2]) >= 0.5 || Math.abs(geo.d[2]) >= 0.5) return false;
  const top = (g: MemberGeo, z: number): number => z + halfExtentAlong(g, [0, 0, 1]);
  return Math.abs(top(geo, endPoint(geo, end)[2]) - top(node.support, node.axisPoint[2])) <= FLUSH_TOLERANCE_MM;
};

/**
 * @affects plant.steelConnections.connections (one record per member end connected; an end that already has a record gets it replaced, same id)
 * @invariant node = a member end within toleranceMm of another member section surface; the rule picks brace -> gusset, collinear end-to-end -> splice, else shear_clip, or `kind` forces one (unsuitable nodes are skipped and listed); sizes come from the rule table (indicative detailing, not a design check); a flush supported beam (top within 15 mm) gets a cope; ids are step-scoped (`steelcon-<step>.<k>`)
 * @failure non-mm -> SCN_UNITS_UNSUPPORTED; unknown member -> SCN_MEMBER_UNKNOWN; no members -> SCN_NO_MEMBER; no member end at a node -> SCN_NO_NODE; every node unsuitable for `kind` -> SCN_KIND_UNSUITABLE (nothing applied)
 */
export const addAssemblyConnections = defineCommand({
  name: 'add_assembly_connections',
  description:
    'Detail steel assembly connections by rule at member ends that frame into another member (autoconnect by tolerance: a member end within toleranceMm of another member section, default 25 mm; memberIds default = every steel member). ' +
    'kind "auto" (default) picks by rule: a brace -> "gusset" plate; a member continuing a collinear member end to end -> "splice" (flange + web plates); any other member -> "shear_clip" (pair of clip angles); or force "shear_clip" / "fin_plate" / "gusset" / "splice" (nodes it does not suit are skipped and listed). ' +
    'A supported I beam whose top is flush with its support (within 15 mm) gets a cope (top flange cutback): data gives its depth, length and the removed mass. Plate, angle, bolt (M20 default) and weld quantities come from an indicative rule table (llull default detailing, NOT a connection design check) and join quantity_takeoff. ' +
    'A member end that already has a connection gets it replaced. The records are details, not solids: no mesh is added. Read them with steel_connection_takeoff. Mm documents only.',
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
    const existing = new Map(steelConnectionsOf(slice).map((connection) => [`${connection.memberId}:${connection.end}`, connection]));
    const tolerance = params.toleranceMm ?? 25;
    const only = params.supportIds === undefined ? undefined : new Set(params.supportIds);
    const records: SteelConnection[] = [];
    const skipped: Array<{ memberId: string; end: string; reason: string }> = [];
    let nodes = 0;
    for (const id of params.memberIds ?? [...geos.keys()]) {
      const geo = geos.get(id) as MemberGeo;
      for (const end of ['start', 'end'] as const) {
        const node = findNode(geos, geo, end, tolerance, only);
        if (node === null) continue;
        nodes += 1;
        const requested = params.kind ?? 'auto';
        const kind = requested === 'auto' ? ruleKind(geo, node) : requested;
        if (
          kind === 'splice' &&
          geo.id > node.support.id &&
          (['start', 'end'] as const).some((partnerEnd) => findNode(geos, node.support, partnerEnd, tolerance, new Set([geo.id])) !== null)
        )
          continue;
        const reason = unsuitable(kind, geo, node);
        if (reason !== null) {
          skipped.push({ memberId: id, end, reason });
          continue;
        }
        const cope =
          (kind === 'shear_clip' || kind === 'fin_plate') && params.cope !== false && flush(geo, end, node)
            ? copeFor(geo.profile, node.support.profile)
            : null;
        records.push({
          id: existing.get(`${id}:${end}`)?.id ?? nextId('steelcon'),
          kind,
          memberId: id,
          end,
          supportId: node.support.id,
          nodeMm: endPoint(geo, end),
          ...(cope === null ? {} : { cope }),
          detail: sizeConnection(kind, geo.profile, params.boltDiameterMm ?? DEFAULT_BOLT_DIAMETER_MM, cope),
        });
      }
    }
    if (nodes === 0)
      return fail('SCN_NO_NODE', `no member end lies within ${tolerance} mm of another member`, params.memberIds ?? [], ['toleranceMm']);
    if (records.length === 0)
      return fail(
        'SCN_KIND_UNSUITABLE',
        skipped.map((entry) => `${entry.memberId} ${entry.end}: ${entry.reason}`).join('; '),
        params.memberIds ?? [],
        ['kind'],
      );
    const document = withSteelConnections(doc, {
      ...slice,
      connections: { ...slice.connections, ...Object.fromEntries(records.map((record) => [record.id, record])) },
      order: [...slice.order, ...records.filter((record) => !slice.order.includes(record.id)).map((record) => record.id)],
    });
    const totals = connectionTotals(records);
    return {
      document,
      summary: `Detailed ${records.length} connection(s): ${Object.entries(totals.byKind)
        .map(([kind, n]) => `${n} ${kind}`)
        .join(
          ', ',
        )}; ${totals.bolts} bolts, ${totals.massKg.toFixed(1)} kg of plate / angle${totals.copeRemovedKg > 0 ? `, cope removes ${totals.copeRemovedKg.toFixed(2)} kg` : ''}${skipped.length > 0 ? `; skipped ${skipped.length} node(s): ${skipped.map((entry) => `${entry.memberId} ${entry.end}`).join(', ')}` : ''}.`,
      affected: records.map((record) => record.id),
      data: { connections: records.map(connectionRow), skipped, totals },
    };
  },
});
