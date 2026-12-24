// Palette catalog: app actions + EVERY registry command (L5), so all registered commands are reachable from the UI.

import type { CommandDefinition } from '@core/commands/types';
import { listCommands } from '@core/commands/registry';
import { type GizmoMode, useLayoutStore, useStore, useThemeStore, useToolStore } from '@ui/store';
import type { PanelId } from '@ui/workspaces/workspacePanels';
import type { IconName } from '@ui/components/Icon';
import { deleteSelection, duplicateSelection, selectAllVisible } from '@ui/actions/selectionActions';
import { zoomToFit } from '@ui/actions/viewActions';
import { createSolid } from '@ui/actions/createSolid';
import { DRAW_TOOL_KEYS, GIZMO_KEYS } from '@ui/hooks/shortcuts';
import { SOLID_PRESETS } from '@ui/components/toolbar/solidPresets';
import { DRAW_TOOLS } from '@ui/components/toolbar/drawTools';
import { WORKSPACES, workspacePanels } from '@ui/workspaces/panelRegistry';
import { availableTemplates } from '@ui/studies/studyCatalog';
import { startStudy } from '@ui/studies/startStudy';
import { TOOLSET_NAMES, type ToolsetName, toolsetOf } from '@protocol/toolsets';
import { fuzzyScore } from './fuzzyMatch';
import { commandLabel } from './paramForm';
import { startCageEditing, startFaceEditing, toggleControlNet } from '@ui/actions/freeformActions';

/** Registry commands are grouped by their toolset, so a search result says what area it belongs to. */
const TOOLSET_GROUPS = {
  core: 'Model',
  '2d': '2D drafting',
  '3d': '3D solids',
  measure: 'Measure',
  parametric: 'Parametric',
  assembly: 'Assembly',
  flight: 'Flight dynamics',
  materials: 'Materials',
  'material-lab': 'Material lab',
  analysis: 'Analysis',
  review: 'Review',
  manufacturing: 'Manufacturing',
  fasteners: 'Fasteners',
  aerodynamics: 'Aerodynamics',
  fluids: 'Fluids / propulsion',
  flow: 'Flow',
  exchange: 'Import / export',
  building: 'Building',
  piping: 'Piping',
  plant_structures: 'Plant structures / access',
  plant_equipment: 'Plant equipment',
  plant_data: 'Plant data',
  plant_interop: 'Plant interop (Smart 3D)',
  coordination: 'Model coordination (status, To Do, integrity)',
  electrical: 'Electrical containment and cables',
  hvac: 'HVAC ductwork and air systems',
  supports: 'Pipe support assemblies',
  spaces: 'Spaces (keep-out, maintenance, hazardous areas)',
  coordinates: 'Coordinate systems and grids',
  drawings: 'Drawings by volume and query (view styles, update)',
  pipestress: 'Pipe stress',
  pid: 'P&ID schematics',
  civil: 'Civil / site',
  design: 'Design (.lld)',
  pmi: 'GD&T / PMI',
  plm: 'PLM / configuration',
  scan: 'Point clouds',
  mesh: 'Mesh modelling',
  implicit: 'Implicit / lattices',
  environment: 'Space environment',
  freeform: 'Freeform / direct editing',
} as const satisfies Record<ToolsetName, string>;

const OTHER_COMMANDS_GROUP = 'Other commands' as const;

type PaletteGroup =
  | 'Suggested for the selection'
  | 'Recent'
  | 'Create'
  | 'Draw'
  | 'View'
  | 'Edit'
  | 'Studies'
  | 'Panels'
  | (typeof TOOLSET_GROUPS)[ToolsetName]
  | typeof OTHER_COMMANDS_GROUP;

interface PaletteItemBase {
  /** Recents key: `action:…` / `command:<name>`. */
  id: string;
  label: string;
  group: PaletteGroup;
  hint: string;
  /** Command name, synonyms. */
  keywords: string;
  icon: IconName;
  shortcut?: string;
}

interface PaletteAction extends PaletteItemBase {
  kind: 'action';
  run(): void;
}

interface PaletteCommand extends PaletteItemBase {
  kind: 'command';
  command: CommandDefinition<unknown>;
}

export type PaletteItem = PaletteAction | PaletteCommand;

type ActionRow = [
  id: string,
  group: PaletteGroup,
  label: string,
  hint: string,
  icon: IconName,
  run: () => void,
  keywords?: string,
  shortcut?: string,
];

function action(...[id, group, label, hint, icon, run, keywords = '', shortcut]: ActionRow): PaletteAction {
  return { kind: 'action', id: `action:${id}`, group, label, hint, icon, keywords, run, ...(shortcut !== undefined && { shortcut }) };
}

const tools = (): ReturnType<typeof useToolStore.getState> => useToolStore.getState();
const layout = (): ReturnType<typeof useLayoutStore.getState> => useLayoutStore.getState();
const store = (): ReturnType<typeof useStore.getState> => useStore.getState();
const gizmoRow = (mode: GizmoMode, verb: string, hint: string, icon: IconName, keywords: string): ActionRow => [
  `gizmo-${mode}`,
  'View',
  `${verb} gizmo`,
  hint,
  icon,
  () => tools().setGizmoMode(mode),
  keywords,
  GIZMO_KEYS[mode],
];

const STATIC_ACTIONS: ReadonlyArray<ActionRow> = [
  ['view-3d', 'View', 'Switch to 3D view', 'Perspective modeling view', 'cube', () => tools().setViewMode('3d'), '', '3'],
  ['view-2d', 'View', 'Switch to 2D view', 'Top-down drafting view', 'square', () => tools().setViewMode('2d'), '', '2'],
  ['zoom-fit', 'View', 'Zoom to fit', 'Frame the whole model in the view', 'fit', zoomToFit, 'frame all home reset camera', 'F'],
  gizmoRow('translate', 'Move', 'Drag selected solids along axes (3D)', 'transformMove', 'translate transform'),
  gizmoRow('rotate', 'Rotate', 'Rotate selected solids (3D)', 'transformRotate', 'transform'),
  gizmoRow('scale', 'Scale', 'Scale selected solids (3D)', 'transformScale', 'transform resize'),
  [
    'theme',
    'View',
    'Toggle light / dark theme',
    'Switch the color theme',
    'sun',
    () => useThemeStore.getState().toggleTheme(),
    'appearance mode color',
  ],
  [
    'edit-faces',
    'Edit',
    'Edit faces (drag handles)',
    'Push / pull, flush or draft a face of the selected solid by dragging',
    'cube',
    startFaceEditing,
    'direct push pull replace draft move faces freeform',
  ],
  [
    'edit-cage',
    'Edit',
    'Edit subdivision cage',
    'Move, extrude, inset and loop-cut the cage of the selected subdivision solid',
    'cube',
    startCageEditing,
    'direct subdivision cage freeform loop cut',
    'Tab',
  ],
  [
    'toggle-control-net',
    'View',
    'Show / hide control net',
    'Poles of the selected NURBS curve or surface; drag one to reshape',
    'eye',
    toggleControlNet,
    'poles control polygon nurbs freeform edit_nurbs',
  ],
  ['undo', 'Edit', 'Undo', 'Revert the last change', 'undo', () => store().undo(), '', 'Ctrl Z'],
  ['redo', 'Edit', 'Redo', 'Re-apply the last undone change', 'redo', () => store().redo(), '', 'Ctrl Y'],
  ['duplicate', 'Edit', 'Duplicate selection', 'Copy the selected entities', 'copy', duplicateSelection, '', 'Ctrl D'],
  ['delete', 'Edit', 'Delete selection', 'Remove the selected entities', 'trash', deleteSelection, 'remove erase', 'Del'],
  ['select-all', 'Edit', 'Select all', 'Select everything that is not hidden', 'cursor', selectAllVisible, 'everything', 'Ctrl A'],
  ['clear-selection', 'Edit', 'Clear selection', 'Deselect everything', 'cursor', () => store().clearSelection(), 'deselect', 'Esc'],
  [
    'toggle-sidebar',
    'Panels',
    'Toggle document browser',
    'Show or hide the left panel',
    'panelLeft',
    () => layout().toggleSidebar(),
    'sidebar',
  ],
  [
    'toggle-inspector',
    'Panels',
    'Toggle properties inspector',
    'Show or hide the right panel',
    'panelRight',
    () => layout().toggleInspector(),
    'properties',
  ],
];

/** Words people type for a panel whose label is plainer than its trade name. */
const PANEL_KEYWORDS: Readonly<Partial<Record<PanelId, string>>> = {
  analysis: 'analysis fea finite element thermal',
  mechanisms: 'mechanisms joints physics dynamics',
  configurations: 'configurations',
  fasteners: 'fasteners',
  aero: 'aerodynamics',
  flow: 'cfd',
  pipestress: 'pipe stress',
  review: 'review prototype',
  workspace: 'workspace explorer',
  civil: 'civil terrain',
  sheets: 'drawing sheets',
  pmi: 'pmi gd&t',
  manufacturing: 'manufacturing',
};

function appActions(): PaletteAction[] {
  return [
    ...SOLID_PRESETS.map((preset) =>
      action(
        `solid-${preset.command}`,
        'Create',
        `Add ${preset.label.toLowerCase()}`,
        'One click: default size, placed in view and selected',
        preset.icon,
        () => createSolid(preset),
        `${preset.command} solid 3d primitive`,
      ),
    ),
    ...DRAW_TOOLS.map((spec) =>
      action(
        `draw-${spec.tool}`,
        'Draw',
        `Draw ${spec.label.toLowerCase()}`,
        `2D tool: ${spec.tip}`,
        spec.icon,
        () => tools().setDrawTool(spec.tool),
        'sketch 2d tool',
        DRAW_TOOL_KEYS[spec.tool],
      ),
    ),
    ...STATIC_ACTIONS.map((row) => action(...row)),
    ...availableTemplates().map((template) =>
      action(
        `study-${template.id}`,
        'Studies',
        `Study: ${template.label.toLowerCase()}`,
        `${template.question} ${template.answer}`,
        template.icon,
        () => startStudy(template),
        'analysis simulate fea check',
      ),
    ),
    ...WORKSPACES.flatMap(({ id, label: workspace }) =>
      workspacePanels(id).map((spec) =>
        action(
          `panel-${spec.id}`,
          'Panels',
          `Open ${spec.label}`,
          `${workspace}: ${spec.description}`,
          spec.icon,
          () => layout().openPanel(spec.id),
          PANEL_KEYWORDS[spec.id] ?? '',
        ),
      ),
    ),
    action(
      'shortcuts',
      'Panels',
      'Keyboard shortcuts',
      'Show every shortcut',
      'keyboard',
      () => tools().setShortcutsOpen(true),
      'help keys',
      '?',
    ),
  ];
}

function commandGroup(name: string): PaletteGroup {
  const toolset = toolsetOf(name);
  return toolset === undefined ? OTHER_COMMANDS_GROUP : TOOLSET_GROUPS[toolset];
}

/** Toolset order, then registry order inside a toolset (stable sort): each group is one run under one header. */
function toolsetRank(name: string): number {
  const toolset = toolsetOf(name);
  return toolset === undefined ? TOOLSET_NAMES.length : TOOLSET_NAMES.indexOf(toolset);
}

/** Commands needing input get "…" (they open a form). */
function commandItem(command: CommandDefinition<unknown>): PaletteCommand {
  const needsInput = Object.keys(command.paramsSchema.properties).length > 0;
  return {
    kind: 'command',
    id: `command:${command.name}`,
    group: commandGroup(command.name),
    label: `${commandLabel(command.name)}${needsInput ? '…' : ''}`,
    hint: command.description,
    keywords: `${command.name} ${command.annotations?.readOnly === true ? 'query inspect ' : ''}${command.description}`,
    icon: command.annotations?.readOnly === true ? 'info' : 'zap',
    command,
  };
}

/** App actions first, then registry commands grouped by toolset. */
export function allPaletteItems(): PaletteItem[] {
  const commands = [...listCommands()].sort((a, b) => toolsetRank(a.name) - toolsetRank(b.name));
  return [...appActions(), ...commands.map(commandItem)];
}

/** Typed-query score bonuses (a label prefix hit scores 120 per token): enough to break a tie, not to beat a clearly better match. */
const SUGGESTED_BONUS = 40;
const RECENT_BONUS = 20;

/**
 * Empty query: suggestions for the selection, recents (group 'Recent'), then catalog order; else best score first (suggested and
 * recent items get a bonus), ties in catalog order.
 */
export function searchPaletteItems(
  items: readonly PaletteItem[],
  query: string,
  recentIds: readonly string[],
  suggestedIds: readonly string[] = [],
): PaletteItem[] {
  if (query.trim() === '') {
    const byId = new Map(items.map((item) => [item.id, item]));
    const pinned = (ids: readonly string[], group: PaletteGroup, skip: ReadonlySet<string>): PaletteItem[] =>
      ids
        .filter((id) => !skip.has(id))
        .map((id) => byId.get(id))
        .filter((item): item is PaletteItem => item !== undefined)
        .map((item): PaletteItem => ({ ...item, group }));
    const suggested = pinned(suggestedIds, 'Suggested for the selection', new Set());
    const suggestedSet = new Set(suggested.map((item) => item.id));
    const recent = pinned(recentIds, 'Recent', suggestedSet);
    const pinnedSet = new Set([...suggestedSet, ...recent.map((item) => item.id)]);
    return [...suggested, ...recent, ...items.filter((item) => !pinnedSet.has(item.id))];
  }
  // A match that fits the selection (or was used lately) outranks an equal one that does not: "fillet" with a box selected is the
  // solid fillet, not the 2D one.
  const suggested = new Set(suggestedIds);
  const recent = new Set(recentIds);
  const bonus = (id: string): number => (suggested.has(id) ? SUGGESTED_BONUS : 0) + (recent.has(id) ? RECENT_BONUS : 0);
  return items
    .map((item, index) => {
      const score = fuzzyScore(query, item.label, item.keywords);
      return { item, index, score: score > 0 ? score + bonus(item.id) : 0 };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}
