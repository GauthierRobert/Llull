/** `workspace_hierarchy` (S3P-CPY-07, FR-S3P-22 / FR-S3P-42 / FR-SVC-03 / FR-SVC-04 / FR-SVC-28): the tabs of the Workspace Explorer as read-only trees. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { report } from '@core/commands/noop';
import { analysisTab } from '../workspace/analysisTab';
import { assemblyTab } from '../workspace/assemblyTab';
import { spaceTab } from '../workspace/spaceTab';
import { systemTab } from '../workspace/systemTab';
import { Budget, countNodes, DEFAULT_MAX_NODES, MAX_NODES_LIMIT, WORKSPACE_TABS, type WorkspaceNode } from '../workspace/tree';
import { wbsTab } from '../workspace/wbsTab';

function countKinds(nodes: readonly WorkspaceNode[], into: Record<string, number>): void {
  for (const node of nodes) {
    into[node.kind] = (into[node.kind] ?? 0) + 1;
    countKinds(node.children, into);
  }
}

/**
 * @affects none (query: returns the same document; the tree is in `data`)
 * @invariant derived from the current document on every call, so a rename, move or delete shows at once; a tab with no data answers an empty tree; the tree never exceeds maxNodes (truncated true)
 * @failure none for a valid tab (the schema refuses another); unknown objects are never listed
 */
export const workspaceHierarchy = defineCommand({
  name: 'workspace_hierarchy',
  description:
    'Query: one tab of the Workspace Explorer as a tree of { id, kind, name, children }. tab "system": pipe lines (pipe_line) with their runs (pipe_run), HVAC systems (hvac_system) with their duct runs (duct_run), containment runs (containment_run) with the cables routed through them (cable). ' +
    'tab "assembly": equipment (equipment; a skid holds its child equipment, an equipment its foundation) and the support assemblies (support_assembly) with the supports placed from them (support), then the trapezes (trapeze). ' +
    'tab "space": the spaces by their parent, kind = the space kind (area, zone, keep_out, ...); includeObjects true adds the objects whose centroid is inside each space as leaves. ' +
    'tab "wbs": the work packages (cwa > cwp > ewp / iwp, kind = the package kind); includeObjects true adds the spaces, systems and objects each package names as leaves. ' +
    'tab "analysis": the pipe stress models (stress_model) with their load cases (load_case) and the pipes / runs they cover. ' +
    'maxNodes (default 5000, at most 100000) caps the tree: data.truncated is true when it was cut. Returns data = { tab, tree, counts { nodes, byKind }, truncated, maxNodes }. Does not modify the document.',
  annotations: { readOnly: true, idempotent: true },
  params: z.object({
    tab: z.enum(WORKSPACE_TABS).describe('system | assembly | space | wbs | analysis: the Workspace Explorer tab.'),
    includeObjects: z
      .boolean()
      .describe('space and wbs tabs: also list the objects of each space / the members of each package as leaves. Default false.')
      .optional(),
    maxNodes: z
      .number()
      .int()
      .min(1)
      .max(MAX_NODES_LIMIT)
      .describe(`Most nodes the tree may hold. Default ${DEFAULT_MAX_NODES}.`)
      .optional(),
  }),
  run: (doc, { tab, includeObjects, maxNodes }): CommandResult => {
    const budget = new Budget(maxNodes ?? DEFAULT_MAX_NODES);
    const objects = includeObjects ?? false;
    const tree =
      tab === 'system'
        ? systemTab(doc, budget)
        : tab === 'assembly'
          ? assemblyTab(doc, budget)
          : tab === 'space'
            ? spaceTab(doc, budget, objects)
            : tab === 'wbs'
              ? wbsTab(doc, budget, objects)
              : analysisTab(doc, budget);
    const nodes = countNodes(tree);
    const byKind: Record<string, number> = {};
    countKinds(tree, byKind);
    return report(
      doc,
      `workspace_hierarchy ${tab}: ${nodes} node(s) under ${tree.length} root(s)${budget.truncated ? `; truncated at ${maxNodes ?? DEFAULT_MAX_NODES} node(s)` : ''}.`,
      { tab, tree, counts: { nodes, byKind }, truncated: budget.truncated, maxNodes: maxNodes ?? DEFAULT_MAX_NODES },
    );
  },
});
