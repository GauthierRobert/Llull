// The answer to the question the study asked, in one sentence, above the numbers. Reads recorded results and the materials' yield
// strengths; the margins table below stays the reference for a certified check.

import React from 'react';
import type { AnalysisCase } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { strengthMpa, stressPerMpa } from '@cae/index';
import { classNames } from '@ui/classNames';
import type { StatusTone } from '@ui/kit/PanelParts';
import { formatSignificant } from '@ui/viewModel/analysis/quantityFormat';

interface Verdict {
  readonly tone: StatusTone;
  readonly answer: string;
  readonly detail: string;
  /** What a good answer aims for and what the calculation leaves out: a pass is an estimate, never a promise. */
  readonly limits?: string;
}

/** Reserve below which a part that holds is still reported as tight. */
const COMFORTABLE_RESERVE = 1.5;

const STRENGTH_LIMITS = `An estimate: aim for ${COMFORTABLE_RESERVE} or more. It leaves out repeated and sudden loads, heat, screws and welds.`;
const BUCKLING_LIMITS = `An estimate for a perfectly straight part: aim for ${COMFORTABLE_RESERVE} or more. Real parts fold earlier.`;

/** The lowest yield strength of the studied parts; null when one of them has none. */
function lowestYieldMpa(doc: CadDocument, study: AnalysisCase): number | null {
  const strengths = Object.keys(study.parts).map((id) => {
    const material = doc.entities[id]?.materialId;
    return material === undefined ? null : strengthMpa(doc, material, 'Fty');
  });
  if (strengths.length === 0 || strengths.includes(null)) return null;
  return Math.min(...strengths.filter((value) => value !== null));
}

function strengthVerdict(doc: CadDocument, study: AnalysisCase): Verdict | null {
  const peaks = (study.results?.loadCases ?? []).map((loadCase) => loadCase.maxVonMises.value / stressPerMpa(study.unitSystem));
  const peak = Math.max(0, ...peaks);
  if (peak <= 0) return null;
  const yieldMpa = lowestYieldMpa(doc, study);
  if (yieldMpa === null)
    return {
      tone: 'info',
      answer: 'Solved, but the material has no yield strength',
      detail: 'Give it one (Fty) in the Materials panel to know whether the part holds.',
    };
  const reserve = yieldMpa / peak;
  const factor = `Safety factor ${formatSignificant(reserve, 2)}: the peak stress is ${formatSignificant(peak)} MPa and the material yields at ${formatSignificant(yieldMpa)} MPa.`;
  if (reserve < 1) return { tone: 'bad', answer: 'No, it would bend for good', detail: factor };
  if (reserve < COMFORTABLE_RESERVE)
    return { tone: 'warn', answer: 'It should hold, with little reserve', detail: factor, limits: STRENGTH_LIMITS };
  return { tone: 'ok', answer: 'Yes, it should hold', detail: factor, limits: STRENGTH_LIMITS };
}

function bucklingVerdict(study: AnalysisCase): Verdict | null {
  // A negative factor buckles under the reversed load: the smallest magnitude still says how close folding is.
  const factors = (study.results?.bucklingFactors ?? []).filter((factor) => factor > 0);
  const [first] = [...factors].sort((a, b) => a - b);
  if (first === undefined) return null;
  const detail = `It folds at ${formatSignificant(first)} times the applied load.`;
  if (first < 1) return { tone: 'bad', answer: 'Yes, it would buckle', detail };
  return first < COMFORTABLE_RESERVE
    ? { tone: 'warn', answer: 'It should not buckle, but it is close', detail, limits: BUCKLING_LIMITS }
    : { tone: 'ok', answer: 'No, it should not buckle', detail, limits: BUCKLING_LIMITS };
}

function vibrationVerdict(study: AnalysisCase): Verdict | null {
  // Free-free modes at (nearly) zero are the part drifting, not vibrating.
  const first = (study.results?.frequenciesHz ?? []).find((frequency) => frequency > 1);
  if (first === undefined) return null;
  return {
    tone: 'info',
    answer: `It rings at ${formatSignificant(first)} Hz`,
    detail: `Keep motors and other sources away from this frequency (${formatSignificant(first * 60)} rpm).`,
  };
}

function heatVerdict(study: AnalysisCase): Verdict | null {
  const thermal = study.results?.thermal;
  if (thermal?.maxT === undefined || thermal.minT === undefined) return null;
  const unit = thermal.temperatureScale === 'K' ? 'K' : '°C';
  return {
    tone: 'info',
    answer: `It reaches ${formatSignificant(thermal.maxT.value)} ${unit}`,
    detail: `The coldest point stays at ${formatSignificant(thermal.minT.value)} ${unit}.`,
  };
}

function answerOf(doc: CadDocument, study: AnalysisCase): Verdict | null {
  switch (study.type) {
    case 'static':
      return strengthVerdict(doc, study);
    case 'buckling':
      return bucklingVerdict(study);
    case 'modal':
      return vibrationVerdict(study);
    case 'heat_steady':
    case 'heat_transient':
      return heatVerdict(study);
    default:
      return null;
  }
}

/** A good answer from a run that fails a check (a mesh too coarse for bending…) is not an answer yet. */
function unlessProblems(verdict: Verdict, problems: number): Verdict {
  if (problems === 0) return verdict;
  const reassuring = verdict.tone === 'ok' || verdict.tone === 'warn';
  return {
    ...verdict,
    tone: reassuring ? 'warn' : verdict.tone,
    answer: reassuring ? 'Not certain yet: a check failed' : verdict.answer,
    detail: `${verdict.detail} See Checks before relying on it.`,
  };
}

/** `problems` = failed checks of the case. */
export function studyVerdict(doc: CadDocument, study: AnalysisCase, problems = 0): Verdict | null {
  const answer = answerOf(doc, study);
  return answer === null ? null : unlessProblems(answer, problems);
}

export function AnalysisVerdict({
  analysisCase,
  document,
  problems,
}: {
  analysisCase: AnalysisCase;
  document: CadDocument;
  problems: number;
}): React.ReactElement | null {
  const verdict = studyVerdict(document, analysisCase, problems);
  if (verdict === null) return null;
  return (
    <div className={classNames('analysis__verdict', `analysis__verdict--${verdict.tone}`)} data-testid="analysis-verdict">
      <strong>{verdict.answer}</strong>
      <p>{verdict.detail}</p>
      {verdict.limits !== undefined && <p className="analysis__verdict-limits">{verdict.limits}</p>}
    </div>
  );
}
