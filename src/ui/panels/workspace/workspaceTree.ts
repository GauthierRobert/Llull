// The answer of the read-only `workspace_hierarchy` command, checked at the boundary: unknown shapes are dropped, never trusted.

export interface WorkspaceNode {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly children: readonly WorkspaceNode[];
}

export interface WorkspaceTree {
  readonly tree: readonly WorkspaceNode[];
  readonly nodes: number;
  readonly truncated: boolean;
  readonly maxNodes: number;
}

export const WORKSPACE_TABS = ['system', 'assembly', 'space', 'wbs', 'analysis'] as const;
export type WorkspaceTab = (typeof WORKSPACE_TABS)[number];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

function parseNode(value: unknown): WorkspaceNode | null {
  if (!isRecord(value) || typeof value['id'] !== 'string' || typeof value['kind'] !== 'string' || typeof value['name'] !== 'string')
    return null;
  const children = Array.isArray(value['children']) ? value['children'].flatMap((child) => parseNode(child) ?? []) : [];
  return { id: value['id'], kind: value['kind'], name: value['name'], children };
}

/** The tree of a `workspace_hierarchy` result, or null when the answer has no tree (a refusal). */
export function parseWorkspaceTree(data: unknown): WorkspaceTree | null {
  if (!isRecord(data) || !Array.isArray(data['tree']) || !isRecord(data['counts'])) return null;
  const nodes = data['counts']['nodes'];
  return {
    tree: data['tree'].flatMap((node) => parseNode(node) ?? []),
    nodes: typeof nodes === 'number' ? nodes : 0,
    truncated: data['truncated'] === true,
    maxNodes: typeof data['maxNodes'] === 'number' ? data['maxNodes'] : 0,
  };
}
