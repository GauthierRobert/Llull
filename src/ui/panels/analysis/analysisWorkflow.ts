// The Analysis panel's workflow: which steps a case needs (by type), which are done, and the one action to take next.
// Pure reading of the recorded case and its verified state (describe_analysis `state`).

import type { AnalysisCase, AnalysisType } from '@core/model/analysis';
import type { WorkflowStepView } from '@ui/panels/PanelParts';

export type WorkflowStepId = 'parts' | 'supports' | 'loads' | 'thermal' | 'mesh' | 'solve';
export type FeaRunTool = 'fea_mesh' | 'fea_solve';

interface WorkflowStep extends WorkflowStepView {
  id: WorkflowStepId;
}

type NextAction =
  | { readonly kind: 'command'; readonly step: WorkflowStepId; readonly label: string; readonly command: string }
  | { readonly kind: 'run'; readonly step: WorkflowStepId; readonly label: string; readonly tools: readonly FeaRunTool[] }
  | { readonly kind: 'results'; readonly step: 'solve'; readonly label: string };

export interface AnalysisWorkflow {
  readonly steps: readonly WorkflowStep[];
  /** null only for a state the panel cannot act on (untrusted / missing artifacts). */
  readonly next: NextAction | null;
  /** One line saying where the case stands, in plain words. */
  readonly headline: string;
}

const HEAT_ONLY: readonly AnalysisType[] = ['heat_steady', 'heat_transient'];
/** Free-free is a valid set-up: supports are optional. */
const SUPPORTS_OPTIONAL: readonly AnalysisType[] = ['modal', 'explicit_dynamics', 'am_build_distortion'];
/** Loads do not drive the solve (modes), or come from the type's own set-up commands. */
const NO_LOAD_STEP: readonly AnalysisType[] = [
  'modal',
  'explicit_dynamics',
  'am_build_distortion',
  'frequency_response',
  'random_response',
];

const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

function countStep(id: WorkflowStepId, label: string, count: number, noun: string, optional: boolean): WorkflowStep {
  const status = count > 0 ? 'done' : optional ? 'optional' : 'todo';
  return { id, label, status, detail: count > 0 ? plural(count, noun) : optional ? 'optional' : 'to do' };
}

function meshStep(analysisCase: AnalysisCase, state: string): WorkflowStep {
  const summary = analysisCase.meshSummary;
  const nodes = summary === undefined ? 'meshed' : `${summary.nodes.toLocaleString('en-US')} nodes`;
  // The verified state wins over the recorded summary: a solved case has a mesh.
  if (state === 'solved' || state === 'meshed') return { id: 'mesh', label: 'Mesh', status: 'done', detail: nodes };
  if (summary === undefined || state === 'unmeshed') return { id: 'mesh', label: 'Mesh', status: 'todo', detail: 'to do' };
  if (state === 'stale') return { id: 'mesh', label: 'Mesh', status: 'attention', detail: 'out of date' };
  if (state === 'missing' || state === 'untrusted') return { id: 'mesh', label: 'Mesh', status: 'attention', detail: state };
  return { id: 'mesh', label: 'Mesh', status: 'done', detail: nodes };
}

function solveStep(analysisCase: AnalysisCase, state: string): WorkflowStep {
  if (state === 'solved') return { id: 'solve', label: 'Solve', status: 'done', detail: 'solved' };
  if (analysisCase.results !== undefined) return { id: 'solve', label: 'Solve', status: 'attention', detail: 'out of date' };
  return { id: 'solve', label: 'Solve', status: 'todo', detail: 'to do' };
}

const ADD: Readonly<Record<'parts' | 'supports' | 'loads' | 'thermal', { label: string; command: string }>> = {
  parts: { label: 'Add a part', command: 'set_part_idealization' },
  supports: { label: 'Add a support', command: 'add_fea_constraint' },
  loads: { label: 'Add a load', command: 'add_fea_load' },
  thermal: { label: 'Add a thermal condition', command: 'add_thermal_bc' },
};

function nextAction(steps: readonly WorkflowStep[], state: string): NextAction | null {
  const open = steps.find((step) => step.status === 'todo' || step.status === 'attention');
  if (open === undefined) return { kind: 'results', step: 'solve', label: 'View results' };
  if (open.id === 'mesh') {
    if (state === 'missing' || state === 'untrusted') return null;
    return { kind: 'run', step: 'mesh', label: state === 'stale' ? 'Re-mesh & solve' : 'Mesh & solve', tools: ['fea_mesh', 'fea_solve'] };
  }
  if (open.id === 'solve') return { kind: 'run', step: 'solve', label: 'Solve', tools: ['fea_solve'] };
  return { kind: 'command', step: open.id, ...ADD[open.id] };
}

const HEADLINES: Readonly<Record<WorkflowStepId, string>> = {
  parts: 'Choose the solids to analyse.',
  supports: 'Say where the part is held.',
  loads: 'Say what pushes on the part.',
  thermal: 'Give the temperatures or heat flows.',
  mesh: 'Set-up complete: mesh and solve.',
  solve: 'Meshed: ready to solve.',
};

export function buildWorkflow(analysisCase: AnalysisCase, state: string): AnalysisWorkflow {
  const { type } = analysisCase;
  const heat = HEAT_ONLY.includes(type);
  const steps: WorkflowStep[] = [countStep('parts', 'Parts', Object.keys(analysisCase.parts).length, 'part', false)];
  if (!heat)
    steps.push(countStep('supports', 'Supports', analysisCase.constraintOrder.length, 'support', SUPPORTS_OPTIONAL.includes(type)));
  if (!heat && !NO_LOAD_STEP.includes(type)) {
    // thermo_static / coupled: the temperature field is the load; mechanical loads are extra.
    steps.push(countStep('loads', 'Loads', analysisCase.loadOrder.length, 'load', analysisCase.thermal !== undefined));
  }
  if (analysisCase.thermal !== undefined) {
    steps.push(countStep('thermal', 'Thermal', Object.keys(analysisCase.thermal.bcs).length, 'condition', !heat));
  }
  steps.push(meshStep(analysisCase, state), solveStep(analysisCase, state));
  const next = nextAction(steps, state);
  const headline =
    next === null
      ? 'The recorded results cannot be verified on this machine.'
      : next.kind === 'results'
        ? 'Solved: results are up to date.'
        : state === 'stale' && next.kind === 'run'
          ? 'The set-up changed since the last solve.'
          : HEADLINES[next.step];
  return { steps, next, headline };
}

/** Findings the Mesh / Solve button itself resolves (no mesh yet, no results yet): not "problems" of the set-up. */
const RUN_RESOLVES = /_(MESH|RESULTS?)_(MISSING|STALE)$|_NOT_(MESHED|SOLVED)$/;

/** Blocking findings of check_analysis the user has to act on before a run makes sense. */
export function blockingProblems(items: readonly { code: string; severity: string }[]): number {
  return items.filter((item) => item.severity === 'error' && !RUN_RESOLVES.test(item.code)).length;
}
