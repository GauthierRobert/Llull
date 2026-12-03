/** `object_relationships` (TR-S3P-12, FR-S3P-29): the parents and children of an object, to a depth, from the references of the model (no stored graph). */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseRelationships } from '../codes';
import { findNode, relationGraph, relationGraphWithDynamic, type RelationEdge, type RelationGraph } from '../registry';

const MAX_DEPTH = 12;
const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 5000;

interface Related {
  readonly id: string;
  readonly kind: string;
  readonly tag: string | null;
  readonly relation: string;
  readonly pending?: true;
  readonly depth: number;
  readonly via: string;
}

/** Breadth-first walk from `start` along `next` edges to `depth`, each object once, in edge order. */
function walk(
  graph: RelationGraph,
  start: string,
  depth: number,
  edgesOf: (id: string) => readonly RelationEdge[],
  otherEnd: (edge: RelationEdge) => string,
  relations: ReadonlySet<string> | undefined,
): Related[] {
  const seen = new Set<string>([start]);
  const out: Related[] = [];
  let frontier = [start];
  for (let level = 1; level <= depth && frontier.length > 0; level += 1) {
    const next: string[] = [];
    for (const from of frontier)
      for (const edge of edgesOf(from)) {
        const id = otherEnd(edge);
        if (seen.has(id) || (relations !== undefined && !relations.has(edge.relation))) continue;
        seen.add(id);
        next.push(id);
        const node = graph.nodes.get(id);
        out.push({
          id,
          kind: node?.kind ?? 'unknown',
          tag: node?.tag ?? null,
          relation: edge.relation,
          depth: level,
          via: from,
          ...(edge.pending === true ? { pending: true } : {}),
        });
      }
    frontier = next;
  }
  return out;
}

/**
 * @invariant pure query; built on demand from the references each area contributes (registry of relationship providers), never stored; an edge reads "child depends on parent": parents are what the object is hosted by, connected to or derived from (a run: its line, nozzles, spec; a support: its run and member; a provision: the service and the host), children what follows it; each object is listed once at its shortest depth; a cycle ends the walk
 * @failure unknown object -> REL_OBJECT_UNKNOWN; a tag held by several objects -> REL_OBJECT_AMBIGUOUS
 */
export const objectRelationships = defineCommand({
  name: 'object_relationships',
  description:
    'List the relationships of one object (read-only): data.parents = what it depends on (nozzle -> its equipment; run -> line, spec, nozzles / tie-ins / other runs; support -> run, member, slab; member -> footing it stands on; fireproofing -> host; provision -> service and host; drawing -> its drawing volume (or queried object) and view style; view style -> label rules; space -> parent space and attached host; placement constraint -> reference; a run or element in a trench -> the trench), data.children = what depends on it, to `depth` levels (1 = direct). ' +
    'objectId: an id or a tag (equipment tag "P-101", nozzle "P-101:N1", a run / line / support / member / space / provision / foundation id; a foundation is "foundation:<equipment id>"). Each entry: { id, kind, tag, relation, depth, via } (via = the object it was reached through). ' +
    'The chain nozzle -> run -> supports -> member -> footing is walked with depth 4: from the nozzle, children are the run, its supports; from a support, parents are its run and member. includeContents: true adds the objects whose centroid lies in a space (relation containedIn, children of the space). ' +
    'relations restricts to named relations (nozzleOf, runOfLine, usesSpec, connectsTo, continuesFrom, branchesFrom, inlineOf, supportsRun, bearsOn, carries, basePlateOf, connectsMember, framesInto, standsOn, protects, penetrates, inHost, attachedTo, insideSpace, containedIn, foundationOf, servicePortOf, placedRelativeTo, inSystem, onRun, routedIn, inTrench ...). ' +
    'Returns data = { object, depth, parents [], children [], truncated }. Refusals: REL_OBJECT_UNKNOWN, REL_OBJECT_AMBIGUOUS.',
  annotations: { readOnly: true },
  params: z.object({
    objectId: z.string().min(1).describe('Id or tag of the object, e.g. "P-101", "P-101:N1", "line-4", "run-5", "hsup-7".'),
    depth: z.number().int().min(1).max(MAX_DEPTH).optional().describe(`Levels to walk, 1 to ${MAX_DEPTH} (default 1).`),
    direction: z.enum(['both', 'parents', 'children']).optional().describe('Which side to list (default both).'),
    relations: z.array(z.string()).max(40).optional().describe('Only these relation names.'),
    includeContents: z.boolean().optional().describe('For a space: also list the objects whose centroid is inside it.'),
    limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe(`At most this many entries per side (default ${DEFAULT_LIMIT}).`),
  }),
  run: (doc, params): CommandResult => {
    const graph = params.includeContents === true ? relationGraphWithDynamic(doc, graphKey(doc, params.objectId)) : relationGraph(doc);
    const node = findNode(graph, params.objectId);
    if ('code' in node) return refuseRelationships(doc, 'object_relationships', node.code, node.message, [], ['objectId']);
    const depth = params.depth === undefined ? 1 : params.depth;
    const relations = params.relations === undefined ? undefined : new Set(params.relations);
    const limit = params.limit ?? DEFAULT_LIMIT;
    const side = params.direction ?? 'both';
    const all = {
      parents:
        side === 'children'
          ? []
          : walk(
              graph,
              node.id,
              depth,
              (id) => graph.parentsOf.get(id) ?? [],
              (edge) => edge.parent,
              relations,
            ),
      children:
        side === 'parents'
          ? []
          : walk(
              graph,
              node.id,
              depth,
              (id) => graph.childrenOf.get(id) ?? [],
              (edge) => edge.child,
              relations,
            ),
    };
    const truncated = all.parents.length > limit || all.children.length > limit;
    const parents = all.parents.slice(0, limit);
    const children = all.children.slice(0, limit);
    const label = node.tag === undefined ? node.id : `${node.id} (${node.tag})`;
    const names = (items: readonly Related[]): string =>
      items.length === 0
        ? 'none'
        : `${items.length} (${items
            .slice(0, 5)
            .map((item) => `${item.tag ?? item.id} ${item.relation}`)
            .join(', ')}${items.length > 5 ? ', ...' : ''})`;
    return {
      document: doc,
      summary: `object_relationships ${label} [${node.kind}], depth ${depth}: parents ${names(parents)}; children ${names(children)}${truncated ? `; truncated at ${limit}` : ''}.`,
      affected: [],
      data: { object: { id: node.id, kind: node.kind, tag: node.tag ?? null }, depth, parents, children, truncated },
    };
  },
});

/** The id a tag or id names in the static graph (for the on-request edges), else the text itself. */
function graphKey(doc: Parameters<typeof relationGraph>[0], reference: string): string {
  const node = findNode(relationGraph(doc), reference);
  return 'code' in node ? reference : node.id;
}
