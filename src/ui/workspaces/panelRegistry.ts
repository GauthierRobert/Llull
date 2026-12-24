// The single declaration of every browser panel: name, icon, what it is for, how many items it holds, the command it needs.
// The rail, the palette and the study list all read this table; its component is in panelComponents.tsx (a panel may read this table).

import { getCommand } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { IconName } from '@ui/kit/Icon';
import { WORKSPACE_PANELS, type PanelId, type WorkspaceId } from '@ui/viewModel/workspacePanels';

export interface PanelSpec {
  readonly id: PanelId;
  /** Shown under the rail icon and used as the accessible name. */
  readonly label: string;
  readonly icon: IconName;
  /** One line: what the panel is for. */
  readonly description: string;
  /** How many items the document holds for this panel. */
  readonly count: (doc: CadDocument) => number;
  /** Shown only while at least one of these commands is registered (its plugin is installed). */
  readonly needs?: readonly string[];
}

const size = (record: object | undefined): number => (record === undefined ? 0 : Object.keys(record).length);

const PANELS: Readonly<Record<PanelId, Omit<PanelSpec, 'id'>>> = {
  objects: { label: 'Objects', icon: 'cube', description: 'Everything in the model, by layer', count: (doc) => doc.order.length },
  parameters: {
    label: 'Parameters',
    icon: 'parameters',
    description: 'Named values that drive the model',
    count: (doc) => size(doc.parameters),
  },
  history: {
    label: 'History',
    icon: 'history',
    description: 'Every step that built the model: edit one and it rebuilds',
    count: (doc) => doc.featureHistory.length,
  },
  materials: {
    label: 'Materials',
    icon: 'materials',
    description: 'What each part is made of, and how it looks',
    count: (doc) => size(doc.materials),
  },
  layers: { label: 'Layers', icon: 'layers', description: 'Colours, visibility and locks', count: (doc) => doc.layerOrder.length },
  assembly: {
    label: 'Assembly',
    icon: 'assembly',
    description: 'Reusable components and where they are placed',
    count: (doc) => size(doc.components),
  },
  configurations: {
    label: 'Variants',
    icon: 'configurations',
    description: 'Named sets of parameter values: small, medium, large',
    count: (doc) => size(doc.configurations),
  },
  studies: { label: 'Studies', icon: 'sparkle', description: 'Start a study, or go back to one', count: () => 0 },
  analysis: {
    label: 'Stress & heat',
    icon: 'wireframe',
    description: 'Strength, vibration, buckling and temperature of a part',
    count: (doc) => doc.analysis?.caseOrder.length ?? 0,
    needs: ['create_analysis'],
  },
  mechanisms: {
    label: 'Motion',
    icon: 'mechanism',
    description: 'Joints, drives and rigid-body physics',
    count: (doc) => doc.constraintOrder.length + doc.jointOrder.length + doc.driveRelationOrder.length,
  },
  fasteners: {
    label: 'Bolts',
    icon: 'fastener',
    description: 'Choose a fastener, check its preload and margins',
    count: (doc) => size(doc.fasteners?.stacks),
    needs: ['select_fastener'],
  },
  flow: {
    label: 'Flow',
    icon: 'flow',
    description: 'Air or water around the model: pressure, speed, drag',
    count: (doc) => size(doc.cfd?.cases),
    needs: ['create_cfd_case'],
  },
  aero: {
    label: 'Drag & lift',
    icon: 'aero',
    description: 'Quick drag estimate, frontal area, airfoil lift',
    count: (doc) => size(doc.aero?.airfoils) + size(doc.aero?.wings) + size(doc.aero?.bodies),
    needs: ['compute_aero_drag'],
  },
  flight: {
    label: 'Flight',
    icon: 'flight',
    description: 'Fly a scenario and replay the path',
    count: (doc) => size(doc.flight?.scenarios),
    needs: ['run_flight'],
  },
  pipestress: {
    label: 'Piping',
    icon: 'zap',
    description: 'Pipe stress to the piping code, load cases, approval',
    count: (doc) => size(doc.plant?.stress?.models),
    needs: ['analyze_pipe_stress'],
  },
  review: {
    label: 'Checks',
    icon: 'review',
    description: 'Is the model ready to build? Every finding, on the model',
    count: () => 0,
    needs: ['check_prototype', 'check_assembly'],
  },
  building: {
    label: 'Building',
    icon: 'building',
    description: 'Levels, grids, columns, beams, walls and slabs',
    count: (doc) => doc.building?.elementOrder.length ?? 0,
  },
  civil: {
    label: 'Site',
    icon: 'terrain',
    description: 'Terrain, alignments, roads and earthworks',
    count: (doc) => doc.civil?.order.length ?? 0,
  },
  workspace: {
    label: 'Plant',
    icon: 'configurations',
    description: 'Lines, spaces and work packages of the plant',
    count: (doc) =>
      (doc.plant?.piping?.lineOrder.length ?? 0) +
      (doc.systems?.spaces?.spaceOrder.length ?? 0) +
      (doc.systems?.construction?.order.length ?? 0) +
      (doc.plant?.stress?.modelOrder.length ?? 0),
    needs: ['workspace_hierarchy'],
  },
  scan: {
    label: 'Scans',
    icon: 'pointCloud',
    description: 'Point clouds of the existing site',
    count: (doc) => doc.scan?.cloudOrder.length ?? 0,
  },
  data: {
    label: 'Live data',
    icon: 'plug',
    description: 'Sensor and recorded values shown on the model',
    count: (doc) => size(doc.twin?.sources),
    needs: ['bind_data_source'],
  },
  sheets: {
    label: 'Drawings',
    icon: 'square',
    description: 'Printable sheets with views and dimensions',
    count: (doc) => doc.drawings?.order.length ?? 0,
  },
  pmi: {
    label: 'Tolerances',
    icon: 'ruler',
    description: 'Datums, tolerances and sizes attached to the model (PMI)',
    count: (doc) => doc.pmi?.order.length ?? 0,
  },
  manufacturing: {
    label: 'Fabrication',
    icon: 'featureHole',
    description: 'Bent parts, flat patterns and process checks',
    count: (doc) => size(doc.sheetMetal?.parts),
    needs: ['check_sheet_metal'],
  },
};

export function panelSpec(id: PanelId): PanelSpec {
  return { id, ...PANELS[id] };
}

export function isPanelAvailable(id: PanelId): boolean {
  const { needs } = PANELS[id];
  return needs === undefined || needs.some((name) => getCommand(name) !== undefined);
}

/** The panels of a workspace this installation offers, in rail order. */
export function workspacePanels(workspace: WorkspaceId): PanelSpec[] {
  return WORKSPACE_PANELS[workspace].filter(isPanelAvailable).map(panelSpec);
}

interface WorkspaceSpec {
  readonly id: WorkspaceId;
  readonly label: string;
  readonly icon: IconName;
  readonly description: string;
}

export const WORKSPACES: readonly WorkspaceSpec[] = [
  { id: 'design', label: 'Design', icon: 'cube', description: 'Sketch, model and edit the parts' },
  { id: 'analyze', label: 'Analyze', icon: 'wireframe', description: 'Will it hold, move, overheat, fly? Run studies and see the results' },
  { id: 'site', label: 'Building & site', icon: 'building', description: 'Buildings, terrain, plant and scans' },
  { id: 'make', label: 'Make', icon: 'square', description: 'Drawings, tolerances and sheet metal for the workshop' },
];
