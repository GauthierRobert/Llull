/** The Workspace Explorer tree (S3P-CPY-07): `{ id, kind, name, children }` nodes under a node budget (a huge plant answers with `truncated`, never an unbounded tree). */

export const WORKSPACE_TABS = ['system', 'assembly', 'space', 'wbs', 'analysis'] as const;
export type WorkspaceTab = (typeof WORKSPACE_TABS)[number];

export interface WorkspaceNode {
  readonly id: string;
  /** What the node is: `pipe_line`, `pipe_run`, `hvac_system`, `duct_run`, `containment_run`, `cable`, `equipment`, `foundation`, `support_assembly`, `support`, `trapeze`, a space kind, a package kind, `stress_model`, `load_case`, `object`, `system`, ... */
  readonly kind: string;
  readonly name: string;
  readonly children: readonly WorkspaceNode[];
}

/** How many nodes a tab may hold. */
export const DEFAULT_MAX_NODES = 5000;
export const MAX_NODES_LIMIT = 100000;

/** Counts the nodes made and refuses past the limit; a parent takes its place before its children (pre-order), so the roots always survive. */
export class Budget {
  count = 0;
  truncated = false;
  constructor(private readonly max: number) {}

  get spent(): boolean {
    return this.count >= this.max;
  }

  /** The node with its children made by `children` (not called when the budget is spent), or null once the budget is spent. */
  node(id: string, kind: string, name: string, children: () => readonly WorkspaceNode[] = () => []): WorkspaceNode | null {
    if (this.spent) {
      this.truncated = true;
      return null;
    }
    this.count += 1;
    return { id, kind, name, children: children() };
  }
}

/** The nodes of `items` made by `make`, in order, until the budget is spent (a node it refused is left out). */
export function nodesOf<T>(budget: Budget, items: readonly T[], make: (item: T) => WorkspaceNode | null): WorkspaceNode[] {
  const nodes: WorkspaceNode[] = [];
  for (const item of items) {
    if (budget.spent) {
      budget.truncated = true;
      break;
    }
    const node = make(item);
    if (node !== null) nodes.push(node);
  }
  return nodes;
}

/** The number of nodes in `tree`. */
export function countNodes(tree: readonly WorkspaceNode[]): number {
  return tree.reduce((sum, node) => sum + 1 + countNodes(node.children), 0);
}
