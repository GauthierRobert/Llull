// Which panel belongs to which workspace, in rail order. A workspace is one job (model, study, plan a site, make it): the rail shows
// that job's panels only, all of them, always in the same place. Pure data: the store and the registry both derive from it.

export const WORKSPACE_PANELS = {
  design: ['objects', 'parameters', 'history', 'materials', 'layers', 'assembly', 'configurations'],
  analyze: ['studies', 'analysis', 'mechanisms', 'fasteners', 'flow', 'aero', 'flight', 'pipestress', 'review'],
  site: ['building', 'civil', 'workspace', 'scan', 'data'],
  make: ['sheets', 'pmi', 'manufacturing'],
} as const;

export type WorkspaceId = keyof typeof WORKSPACE_PANELS;
export type PanelId = (typeof WORKSPACE_PANELS)[WorkspaceId][number];

export const WORKSPACE_IDS: readonly WorkspaceId[] = ['design', 'analyze', 'site', 'make'];

const OWNER: ReadonlyMap<string, WorkspaceId> = new Map(
  WORKSPACE_IDS.flatMap((id) => WORKSPACE_PANELS[id].map((panel): [string, WorkspaceId] => [panel, id])),
);

export function isPanelId(value: unknown): value is PanelId {
  return typeof value === 'string' && OWNER.has(value);
}

/** Each panel lives in exactly one workspace, so the open panel names the workspace. */
export function workspaceOfPanel(panel: PanelId): WorkspaceId {
  return OWNER.get(panel) ?? 'design';
}

/** The panel a workspace opens on the first time. */
export function homePanel(workspace: WorkspaceId): PanelId {
  return WORKSPACE_PANELS[workspace][0];
}
