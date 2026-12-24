// Every study the document holds, whatever its kind, with where it stands in plain words. Pure: reads the document only (the open
// panel verifies results against the host's artifacts).

import { execute } from '@core/commands/registry';
import type { AnalysisCase, AnalysisType } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import type { IconName } from '@ui/components/Icon';
import { parseAnalysisList } from '@ui/panels/analysis/analysisData';
import type { StatusTone } from '@ui/panels/PanelParts';
import type { PanelId } from '@ui/workspaces/workspacePanels';

export interface StudyRow {
  /** Unique over all kinds. */
  readonly key: string;
  /** Id of the record in its own panel; null when the panel holds one model (motion). */
  readonly id: string | null;
  readonly name: string;
  /** "Strength", "Air flow"… */
  readonly kind: string;
  readonly icon: IconName;
  readonly panel: PanelId;
  readonly status: { readonly tone: StatusTone; readonly text: string };
}

export const ANALYSIS_KIND: Readonly<Record<AnalysisType, string>> = {
  static: 'Strength',
  modal: 'Vibration',
  buckling: 'Buckling',
  heat_steady: 'Heat',
  heat_transient: 'Heat over time',
  thermo_static: 'Thermal stress',
  coupled_temperature_displacement: 'Coupled heat and stress',
  nonlinear_static: 'Nonlinear strength',
  creep: 'Creep',
  frequency_response: 'Frequency response',
  random_response: 'Random vibration',
  explicit_dynamics: 'Impact',
  am_build_distortion: 'Print distortion',
};

const SOLVED = { tone: 'ok', text: 'Solved' } as const;
const SETUP = { tone: 'info', text: 'Set-up' } as const;

const OUTDATED = { tone: 'warn', text: 'Out of date' } as const;
/** Whether a flow result still fits the geometry takes the full preparation of the case: its own panel says so. */
const HAS_RESULT = { tone: 'info', text: 'Has a result' } as const;

function analysisStatus(study: AnalysisCase, state: string | undefined): StudyRow['status'] {
  if (study.results !== undefined) return state === 'stale' ? OUTDATED : SOLVED;
  return study.meshSummary === undefined ? SETUP : { tone: 'info', text: 'Meshed' };
}

const inOrder = <T>(record: Readonly<Record<string, T>> | undefined): T[] => Object.values(record ?? {});

function analysisRows(doc: CadDocument): StudyRow[] {
  if (doc.analysis === undefined) return [];
  const states = new Map(parseAnalysisList(execute(doc, 'describe_analysis', {}).data).map(({ id, state }) => [id, state]));
  return (doc.analysis?.caseOrder ?? []).flatMap((id) => {
    const study = doc.analysis?.cases[id];
    if (study === undefined) return [];
    return [
      {
        key: `analysis:${id}`,
        id,
        name: study.name,
        kind: ANALYSIS_KIND[study.type],
        icon: 'wireframe' as const,
        panel: 'analysis' as const,
        status: analysisStatus(study, states.get(id)),
      },
    ];
  });
}

function flowRows(doc: CadDocument): StudyRow[] {
  return Object.keys(doc.cfd?.cases ?? {}).map((id) => ({
    key: `flow:${id}`,
    id,
    name: id,
    kind: 'Air flow',
    icon: 'flow',
    panel: 'flow',
    status: doc.cfd?.results?.[id] === undefined ? SETUP : HAS_RESULT,
  }));
}

function motionRow(doc: CadDocument): StudyRow[] {
  const joints = Object.keys(doc.dynamics?.joints ?? {}).length + doc.jointOrder.length;
  if (joints === 0) return [];
  return [
    {
      key: 'motion',
      id: null,
      name: 'Mechanism',
      kind: 'Motion',
      icon: 'mechanism',
      panel: 'mechanisms',
      status: { tone: 'info', text: `${joints} ${joints === 1 ? 'joint' : 'joints'}` },
    },
  ];
}

function otherRows(doc: CadDocument): StudyRow[] {
  const flights = inOrder(doc.flight?.scenarios).map(
    (scenario): StudyRow => ({
      key: `flight:${scenario.id}`,
      id: scenario.id,
      name: scenario.id,
      kind: 'Flight',
      icon: 'flight',
      panel: 'flight',
      status: SETUP,
    }),
  );
  const pipes = Object.keys(doc.plant?.stress?.models ?? {}).map(
    (id): StudyRow => ({ key: `pipe:${id}`, id, name: id, kind: 'Pipe stress', icon: 'zap', panel: 'pipestress', status: SETUP }),
  );
  const bolts = Object.keys(doc.fasteners?.stacks ?? {}).map(
    (id): StudyRow => ({ key: `bolt:${id}`, id, name: id, kind: 'Bolted joint', icon: 'fastener', panel: 'fasteners', status: SETUP }),
  );
  return [...flights, ...pipes, ...bolts];
}

export function listStudies(doc: CadDocument): StudyRow[] {
  return [...analysisRows(doc), ...flowRows(doc), ...motionRow(doc), ...otherRows(doc)];
}
