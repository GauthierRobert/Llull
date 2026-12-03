// The "Simulate" family of the command bar: the engineering studies (stress, heat, motion, flow, flight…) by plain name.
// Picking one opens its panel on the rail; a study with nothing set up yet also opens the form that creates the first case,
// with the selected solids already in it. Presentation data only: the panels and the registry stay the catalog.

import { getCommand } from '@core/commands/registry';
import { type SidebarTab, useLayoutStore, usePaletteStore, useStore } from '@ui/store';
import { SIDEBAR_TAB_COUNTS, SIDEBAR_TAB_SPECS, isSidebarTabAvailable } from '@ui/components/sidebarTabs';
import type { DockTrayItem } from './DockTray';

interface StudySpec {
  tab: SidebarTab;
  label: string;
  hint: string;
  /** Opened with the panel while the document has no case of this kind yet. */
  create?: string;
}

const STUDIES: readonly StudySpec[] = [
  {
    tab: 'analysis',
    label: 'Stress & heat',
    hint: 'finite-element analysis: will the part hold, how far it bends, how hot it gets',
    create: 'create_analysis',
  },
  { tab: 'mechanisms', label: 'Motion', hint: 'joints, drives and rigid-body physics of an assembly' },
  { tab: 'fasteners', label: 'Bolted joints', hint: 'size a fastener stack and check its preload and margins' },
  { tab: 'flow', label: 'Flow', hint: 'CFD: pressure and velocity of a fluid around or through the model', create: 'create_cfd_case' },
  { tab: 'aero', label: 'Aerodynamics', hint: 'drag, frontal area, airfoil lift and pressure' },
  { tab: 'flight', label: 'Flight', hint: 'fly a scenario and read the verdict, the tracking and the path' },
  { tab: 'pipestress', label: 'Pipe stress', hint: 'piping code stress with load cases and approval' },
];

const CHECKS: readonly StudySpec[] = [
  { tab: 'review', label: 'Prototype check', hint: 'is this model ready to build? every finding, located on the model' },
  { tab: 'manufacturing', label: 'Manufacturing', hint: 'sheet-metal parts, flat patterns and process checks' },
];

/** Opens the study's panel (kept on the rail); with nothing set up yet, also the form that creates the first case. */
export function openStudy(spec: Pick<StudySpec, 'tab' | 'create'>): void {
  useLayoutStore.getState().pinSidebarTab(spec.tab);
  const empty = SIDEBAR_TAB_COUNTS[spec.tab](useStore.getState().document) === 0;
  if (spec.create !== undefined && empty && getCommand(spec.create) !== undefined) usePaletteStore.getState().openCommand(spec.create);
}

function items(specs: readonly StudySpec[], close: () => void): DockTrayItem[] {
  return specs
    .filter((spec) => isSidebarTabAvailable(spec.tab, false))
    .map((spec) => ({
      id: `simulate-${spec.tab}`,
      label: spec.label,
      icon: SIDEBAR_TAB_SPECS.find((candidate) => candidate.tab === spec.tab)?.icon ?? 'wireframe',
      hint: spec.hint,
      onPick: () => {
        close();
        openStudy(spec);
      },
    }));
}

export function simulateSections(close: () => void): { id: string; label: string; items: DockTrayItem[] }[] {
  return [
    { id: 'studies', label: 'Study the design', items: items(STUDIES, close) },
    { id: 'readiness', label: 'Check it can be built', items: items(CHECKS, close) },
  ].filter((section) => section.items.length > 0);
}
