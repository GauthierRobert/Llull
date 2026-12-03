/**
 * Registry of relationship providers (TR-S3P-12, FR-SVC-29): every area contributes the nodes it owns and the edges its stored references make. The graph is built on
 * demand from those references and cached per document value (never stored, so it can never disagree with the model).
 * An edge reads "`child` depends on `parent`": the child follows, is hosted by, is connected to or is derived from the parent (a run depends on its nozzle, a support on its run and member).
 * @invariant providers are pure functions of the document; a later kind plugs in with `registerRelationshipProvider` and no caller changes
 */

import type { CadDocument } from '@core/model/types';

export interface RelationNode {
  /** Canonical id: an element id, a record id, `<element id>:<mark>` for a nozzle, `foundation:<element id>` for a foundation record. */
  readonly id: string;
  /** What it is: `equipment`, `nozzle`, `servicePort`, `run`, `line`, `support`, `member`, `space`, ... */
  readonly kind: string;
  /** Its tag, mark or name when it has one. */
  readonly tag?: string | undefined;
}

export interface RelationEdge {
  readonly child: string;
  readonly parent: string;
  /** Relation name from the child's side: `nozzleOf`, `runOfLine`, `bearsOn`, `penetrates`, ... */
  readonly relation: string;
  /** A relation that holds in name only for now (a linked replica that cannot follow its source). */
  readonly pending?: true;
}

export interface RelationshipProvider {
  /** Unique name (`equipment`, `piping`, ...); registering a name again replaces the provider. */
  readonly name: string;
  nodes(doc: CadDocument): readonly RelationNode[];
  edges(doc: CadDocument): readonly RelationEdge[];
  /** Edges that are expensive or only wanted on request (a space's contents): computed for one object when `includeContents` is asked. */
  dynamic?(doc: CadDocument, id: string): { readonly nodes: readonly RelationNode[]; readonly edges: readonly RelationEdge[] };
}

const providers = new Map<string, RelationshipProvider>();

export function registerRelationshipProvider(provider: RelationshipProvider): void {
  providers.set(provider.name, provider);
}

export const relationshipProviders = (): readonly RelationshipProvider[] => [...providers.values()];

export interface RelationGraph {
  readonly nodes: ReadonlyMap<string, RelationNode>;
  readonly parentsOf: ReadonlyMap<string, readonly RelationEdge[]>;
  readonly childrenOf: ReadonlyMap<string, readonly RelationEdge[]>;
  readonly byTag: ReadonlyMap<string, readonly string[]>;
  /** Edges in provider order (one entry per edge whose two ends are nodes). */
  readonly edges: readonly RelationEdge[];
}

const cache = new WeakMap<CadDocument, RelationGraph>();

function assemble(nodes: Iterable<RelationNode>, edges: Iterable<RelationEdge>): RelationGraph {
  const nodeMap = new Map<string, RelationNode>();
  for (const node of nodes) if (!nodeMap.has(node.id)) nodeMap.set(node.id, node);
  const parentsOf = new Map<string, RelationEdge[]>();
  const childrenOf = new Map<string, RelationEdge[]>();
  const kept: RelationEdge[] = [];
  const seen = new Set<string>();
  for (const edge of edges) {
    const key = `${edge.child}\u0000${edge.parent}\u0000${edge.relation}`;
    if (seen.has(key) || !nodeMap.has(edge.child) || !nodeMap.has(edge.parent) || edge.child === edge.parent) continue;
    seen.add(key);
    kept.push(edge);
    parentsOf.set(edge.child, [...(parentsOf.get(edge.child) ?? []), edge]);
    childrenOf.set(edge.parent, [...(childrenOf.get(edge.parent) ?? []), edge]);
  }
  const byTag = new Map<string, string[]>();
  for (const node of nodeMap.values()) if (node.tag !== undefined) byTag.set(node.tag, [...(byTag.get(node.tag) ?? []), node.id]);
  return { nodes: nodeMap, parentsOf, childrenOf, byTag, edges: kept };
}

/** The relationship graph of `doc` (built once per document value). */
export function relationGraph(doc: CadDocument): RelationGraph {
  const cached = cache.get(doc);
  if (cached !== undefined) return cached;
  const all = relationshipProviders();
  const graph = assemble(
    all.flatMap((provider) => provider.nodes(doc)),
    all.flatMap((provider) => provider.edges(doc)),
  );
  cache.set(doc, graph);
  return graph;
}

/** The graph plus the on-request edges of object `id` (a space's contents). */
export function relationGraphWithDynamic(doc: CadDocument, id: string): RelationGraph {
  const base = relationGraph(doc);
  const extra = relationshipProviders().flatMap((provider) => (provider.dynamic === undefined ? [] : [provider.dynamic(doc, id)]));
  if (extra.every((item) => item.edges.length === 0)) return base;
  return assemble(
    [...base.nodes.values(), ...extra.flatMap((item) => item.nodes)],
    [...base.edges, ...extra.flatMap((item) => item.edges)],
  );
}

/** The node `reference` names (an id, else a unique tag), or why not. */
export function findNode(
  graph: RelationGraph,
  reference: string,
): RelationNode | { readonly code: 'REL_OBJECT_UNKNOWN' | 'REL_OBJECT_AMBIGUOUS'; readonly message: string } {
  const byId = graph.nodes.get(reference);
  if (byId !== undefined) return byId;
  const tagged = graph.byTag.get(reference) ?? [];
  if (tagged.length === 1) return graph.nodes.get(tagged[0] as string) as RelationNode;
  if (tagged.length > 1)
    return {
      code: 'REL_OBJECT_AMBIGUOUS',
      message: `"${reference}" names ${tagged.length} objects (${tagged.slice(0, 5).join(', ')}): pass an id`,
    };
  return {
    code: 'REL_OBJECT_UNKNOWN',
    message: `no object "${reference}" in the relationship graph (ids and tags of equipment, nozzles, runs, supports, members, spaces ...)`,
  };
}
