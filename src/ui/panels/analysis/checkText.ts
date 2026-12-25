// The findings of check_analysis for the engineer in front of the panel: what is wrong and what to do, in plain words, with the one button
// that does it. The command's own texts address an agent (command names); a finding not listed here keeps them.

import type { AnalysisCase } from '@core/model/analysis';
import type { CheckItemView } from './analysisData';
import type { StepAction } from './checkActions';

interface PlainText {
  /** Replaces the message; absent = the message already reads well. */
  readonly text?: string;
  readonly fix: string;
  readonly action?: StepAction;
}

const RUN_FIX = 'Run the study.';

const PLAIN: Readonly<Record<string, PlainText>> = {
  FEA_PART_INVALID: { fix: 'Add the solid to study again.', action: { kind: 'setup', label: 'Open the set-up' } },
  FEA_MATERIAL_MISSING: {
    text: 'A part has no material.',
    fix: 'Say what it is made of.',
    action: { kind: 'materials', label: 'Open Materials' },
  },
  FEA_MATERIAL_UNVERIFIED: {
    text: 'The material uses nominal handbook values.',
    fix: "Good for a first answer. Before relying on it, enter your supplier's values.",
    action: { kind: 'materials', label: 'Open Materials' },
  },
  FEA_NO_CONSTRAINTS: {
    text: 'Nothing holds the part.',
    fix: 'Pick the faces that are held.',
    action: { kind: 'support', label: 'Add a support' },
  },
  FEA_NO_LOADS: { text: 'Nothing pushes on the part.', fix: 'Pick where the load acts.', action: { kind: 'load', label: 'Add a load' } },
  FEA_TARGET_FACE_LOST: { fix: 'Pick its faces again.', action: { kind: 'setup', label: 'Open the set-up' } },
  FEA_POINT_LOAD_SINGULAR: { fix: 'Spread the load over a face: the stress at a point or an edge is not a real value.' },
  FEA_PINNED_IS_FIXED: { fix: 'A face of a solid cannot turn when it is held. Use Fixed on purpose, or model the pin in its hole.' },
  FEA_UNDERCONSTRAINED: {
    text: 'The supports still let the part move.',
    fix: 'Hold at least one whole face. For a vibration study of a free part this is normal: the first vibration is reported.',
    action: { kind: 'support', label: 'Add a support' },
  },
  FEA_RIGID_BODY_MODES: { fix: 'Normal for a part that nothing holds: read the first vibration above them.' },
  FEA_LOADS_IGNORED: { text: 'Loads do not change the natural frequencies.', fix: 'Delete them, or start a strength study.' },
  FEA_MESH_MISSING: { text: 'Not run yet.', fix: RUN_FIX, action: { kind: 'run', label: 'Run the study' } },
  FEA_MESH_STALE: { text: 'The set-up changed since the last run.', fix: 'Run it again.', action: { kind: 'run', label: 'Run again' } },
  FEA_RESULTS_MISSING: { text: 'There is no result to read.', fix: RUN_FIX, action: { kind: 'run', label: 'Run the study' } },
  FEA_RESULTS_STALE: { text: 'The set-up changed since the last run.', fix: 'Run it again.', action: { kind: 'run', label: 'Run again' } },
  FEA_SUMMARY_MISMATCH: {
    text: 'The recorded numbers differ from the result files.',
    fix: 'Run the study again to trust them.',
    action: { kind: 'run', label: 'Run again' },
  },
  FEA_MESH_INADEQUATE: {
    text: 'The mesh is too coarse for the thickness of the part.',
    fix: 'The stresses cannot be relied on: use a finer mesh.',
    action: { kind: 'refine', label: 'Refine and run again' },
  },
  FEA_MESH_MARGINAL: {
    text: 'A thin spot of the part has few elements through it.',
    fix: 'Refine the mesh before relying on the stress there.',
    action: { kind: 'refine', label: 'Refine and run again' },
  },
  FEA_PEAK_AT_SHARP_CORNER: {
    text: 'The highest stress sits at a sharp inner corner, where it keeps rising with every finer mesh.',
    fix: 'Give the corner its real radius, or see how the stress moves on other meshes.',
    action: { kind: 'mesh-check', label: 'Check the mesh' },
  },
  FEA_MARGINAL_BAND_UNSET: {
    text: 'No band is set for results that pass with little to spare.',
    fix: 'Optional: set the margin below which a result asks for a second look.',
    action: { kind: 'form', label: 'Set the band', command: 'set_margin_band' },
  },
  FEA_MS_NEGATIVE: {
    text: 'A part does not meet the required safety factor.',
    fix: 'Make it stronger, lower the load, or change the required factor.',
    action: { kind: 'results', label: 'See the margins' },
  },
  FEA_DISPOSITION_PENDING: {
    text: 'A failing or tight result waits for a decision.',
    fix: 'A qualified reviewer accepts or rejects it under the margins.',
    action: { kind: 'results', label: 'See the margins' },
  },
};

const plainOf = (code: string): PlainText | undefined => (Object.hasOwn(PLAIN, code) ? PLAIN[code] : undefined);

export interface CheckText {
  readonly message: string;
  readonly fix: string;
  readonly action: StepAction | null;
}

const LOAD_FREE = 'modal';

export function checkText(item: CheckItemView, study: Pick<AnalysisCase, 'type'>): CheckText {
  const plain = plainOf(item.code);
  if (plain === undefined) return { message: item.message, fix: item.remediation, action: null };
  // A free part is a valid vibration study: no support to add.
  const action = study.type === LOAD_FREE && item.code === 'FEA_UNDERCONSTRAINED' ? null : (plain.action ?? null);
  return { message: plain.text ?? item.message, fix: plain.fix, action };
}

/** Findings that say something about the inputs, not that something is wrong: listed, never counted in the badge. */
const NOTES: ReadonlySet<string> = new Set(['FEA_MATERIAL_UNVERIFIED', 'FEA_MARGINAL_BAND_UNSET', 'FEA_RIGID_BODY_MODES']);

export const isNote = (item: CheckItemView): boolean => item.severity !== 'error' && NOTES.has(item.code);

/** One entry per note, whatever the number of parts it was raised for. */
export function splitNotes<T extends CheckItemView>(items: readonly T[]): { findings: readonly T[]; notes: readonly T[] } {
  const notes = items.filter(isNote);
  return {
    findings: items.filter((item) => !isNote(item)),
    notes: notes.filter((item, index) => notes.findIndex((other) => other.code === item.code) === index),
  };
}
