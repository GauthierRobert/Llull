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

/** Counts the nodes made and refuses past the limit. */
export class Budget {
  count = 0;
  truncated = false;
  constructor(private readonly max: number) {}

  /** The node, or null once the budget is spent (the tab is then truncated). */
  node(id: string, kind: string, name: string, children: readonly WorkspaceNode[] = []): WorkspaceNode | null {
    if (this.count >= this.max) {
      this.truncated = true;
      return null;
    }
    this.count += 1;
    return { id, kind, name, children };
  }
}

/** The nodes of `items` made by `make` (a node the budget refused is left out). */
export function nodesOf<T>(items: readonly T[], make: (item: T) => WorkspaceNode | null): WorkspaceNode[] {
  return items.flatMap((item) => make(item) ?? []);
}
