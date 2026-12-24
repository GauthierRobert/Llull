// What a user can find out about a design, phrased as the question they have. Each entry names the panel that answers it and how it
// starts; the Studies panel, the command bar and the palette all read this list. Data only: `startStudy` acts on it.

import { getCommand } from '@core/commands/registry';
import type { IconName } from '@ui/kit/Icon';
import { isPanelAvailable } from '@ui/workspaces/panelRegistry';
import type { PanelId } from '@ui/viewModel/workspacePanels';
import type { PartStudyType } from '@ui/viewModel/studies/partStudy';

/** `part`: a finite-element study of one part, set up by clicking; `panel`: its panel guides; `command`: opens the creating form. */
type StudyStart =
  | { readonly kind: 'part'; readonly type: PartStudyType }
  /** `body`: the panel studies the selected solids. */
  | { readonly kind: 'panel'; readonly body?: true }
  | { readonly kind: 'command'; readonly command: string };

type StudyGroup = 'part' | 'motion' | 'flow' | 'build';

export interface StudyTemplate {
  readonly id: string;
  readonly question: string;
  /** Short name for menus. */
  readonly label: string;
  /** What you get, in one line. */
  readonly answer: string;
  readonly icon: IconName;
  readonly group: StudyGroup;
  readonly panel: PanelId;
  readonly start: StudyStart;
}

export const STUDY_GROUPS: readonly { readonly id: StudyGroup; readonly label: string }[] = [
  { id: 'part', label: 'Test a part' },
  { id: 'motion', label: 'Move it' },
  { id: 'flow', label: 'Air and flight' },
  { id: 'build', label: 'Before you build' },
];

const TEMPLATES: readonly StudyTemplate[] = [
  {
    id: 'strength',
    question: 'Will it hold?',
    label: 'Strength',
    answer: 'Stress, bending and safety factor under a load',
    icon: 'arrowDown',
    group: 'part',
    panel: 'analysis',
    start: { kind: 'part', type: 'static' },
  },
  {
    id: 'vibration',
    question: 'Will it vibrate?',
    label: 'Vibration',
    answer: 'Natural frequencies and how the part moves at each',
    icon: 'aero',
    group: 'part',
    panel: 'analysis',
    start: { kind: 'part', type: 'modal' },
  },
  {
    id: 'buckling',
    question: 'Will it buckle?',
    label: 'Buckling',
    answer: 'How far a slender part is from folding',
    icon: 'featureLoft',
    group: 'part',
    panel: 'analysis',
    start: { kind: 'part', type: 'buckling' },
  },
  {
    id: 'heat',
    question: 'How hot does it get?',
    label: 'Heat',
    answer: 'Temperature through the part, from heat in and cooling',
    icon: 'sun',
    group: 'part',
    panel: 'analysis',
    start: { kind: 'part', type: 'heat_steady' },
  },
  {
    id: 'motion',
    question: 'How does it move?',
    label: 'Motion',
    answer: 'Joints, motors and gravity, played on the model',
    icon: 'mechanism',
    group: 'motion',
    panel: 'mechanisms',
    start: { kind: 'panel' },
  },
  {
    id: 'bolts',
    question: 'Which bolt do I need?',
    label: 'Bolts',
    answer: 'Fastener choice, preload and margins',
    icon: 'fastener',
    group: 'motion',
    panel: 'fasteners',
    start: { kind: 'panel' },
  },
  {
    id: 'flow',
    question: 'How does air flow around it?',
    label: 'Air flow',
    answer: 'Pressure, speed and streamlines (CFD)',
    icon: 'flow',
    group: 'flow',
    panel: 'flow',
    start: { kind: 'panel', body: true },
  },
  {
    id: 'drag',
    question: 'How much drag?',
    label: 'Drag',
    answer: 'Quick estimate from the frontal area and speed',
    icon: 'arrangeAlign',
    group: 'flow',
    panel: 'aero',
    start: { kind: 'panel', body: true },
  },
  {
    id: 'flight',
    question: 'Will it fly?',
    label: 'Flight',
    answer: 'Fly a scenario and replay the path',
    icon: 'flight',
    group: 'flow',
    panel: 'flight',
    start: { kind: 'panel' },
  },
  {
    id: 'prototype',
    question: 'Is it ready to build?',
    label: 'Readiness',
    answer: 'Overlaps, loose parts, thin walls, joints that jam',
    icon: 'review',
    group: 'build',
    panel: 'review',
    start: { kind: 'panel' },
  },
  {
    id: 'piping',
    question: 'Are the pipes safe?',
    label: 'Pipe stress',
    answer: 'Stress to the piping code, per load case',
    icon: 'zap',
    group: 'build',
    panel: 'pipestress',
    start: { kind: 'panel' },
  },
  {
    id: 'other-analysis',
    question: 'Something more specific',
    label: 'Other analysis',
    answer: 'Nonlinear, creep, impact, random vibration, thermal stress…',
    icon: 'more',
    group: 'build',
    panel: 'analysis',
    start: { kind: 'command', command: 'create_analysis' },
  },
];

export function availableTemplates(): StudyTemplate[] {
  return TEMPLATES.filter(
    ({ panel, start }) => isPanelAvailable(panel) && (start.kind !== 'command' || getCommand(start.command) !== undefined),
  );
}
