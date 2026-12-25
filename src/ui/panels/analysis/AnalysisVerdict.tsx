// The answer to the question the study asked, in one sentence, above the numbers. Reads recorded results and the materials' yield
// strengths; the margins table below stays the reference for a certified check.

import React from 'react';
import type { AnalysisCase } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { appliedFactor, factorReport, firstElasticFrequencyHz, strengthMpa, stressPerMpa } from '@cae/index';
import { classNames } from '@ui/classNames';
import type { StatusTone } from '@ui/panels/PanelParts';
import type { CheckItemView } from './analysisData';
import { blockingProblems } from './analysisWorkflow';
import { runCheckAction } from './checkActions';
import { formatSignificant } from './quantityFormat';
import { useFeaRun } from './useFeaRun';

interface Verdict {
  readonly tone: StatusTone;
  readonly answer: string;
  readonly detail: string;
}

/** Reserve below which a part that holds is still reported as tight. */
const COMFORTABLE_RESERVE = 1.5;

const MISSES_FACTOR = 'Does not meet the required safety factor';
const SHARP_CORNER = 'FEA_PEAK_AT_SHARP_CORNER';

/** The lowest strength of the studied parts; null when one of them has none. */
function lowestStrengthMpa(doc: CadDocument, study: AnalysisCase, property: 'Fty' | 'Ftu'): number | null {
  const strengths = Object.keys(study.parts).map((id) => {
    const material = doc.entities[id]?.materialId;
    return material === undefined ? null : strengthMpa(doc, material, property);
  });
  if (strengths.length === 0 || strengths.includes(null)) return null;
  return Math.min(...strengths.filter((value) => value !== null));
}

interface Reserve {
  /** Strength over peak stress. */
  readonly value: number;
  readonly required: number;
}

/** Smallest reserve against its requirement over the load cases, for breaking (ultimate) or bending for good (yield: limit loads only). */
function worstReserve(study: AnalysisCase, strength: number, check: 'ultimate' | 'yield'): Reserve | null {
  const factors = factorReport(study);
  let worst: Reserve | null = null;
  for (const loadCase of study.results?.loadCases ?? []) {
    const ultimateLoads = Object.values(study.loads).some((load) => load.loadCase === loadCase.name && load.category === 'ultimate');
    const peak = loadCase.maxVonMises.value / stressPerMpa(study.unitSystem);
    if (peak <= 0 || (check === 'yield' && ultimateLoads)) continue;
    const reserve = { value: strength / peak, required: appliedFactor(factors, check, ultimateLoads ? 'ultimate' : 'limit') };
    if (worst === null || reserve.value / reserve.required < worst.value / worst.required) worst = reserve;
  }
  return worst;
}

function strengthVerdict(doc: CadDocument, study: AnalysisCase): Verdict | null {
  const peaks = (study.results?.loadCases ?? []).map((loadCase) => loadCase.maxVonMises.value / stressPerMpa(study.unitSystem));
  const peak = Math.max(0, ...peaks);
  if (peak <= 0) return null;
  const yieldMpa = lowestStrengthMpa(doc, study, 'Fty');
  if (yieldMpa === null)
    return {
      tone: 'info',
      answer: 'Solved, but the material has no yield strength',
      detail: 'Give it one (Fty) in the Materials panel to know whether the part holds.',
    };
  const reserve = yieldMpa / peak;
  const factor = `Safety factor ${formatSignificant(reserve, 2)}: the peak stress is ${formatSignificant(peak)} MPa and the material yields at ${formatSignificant(yieldMpa)} MPa.`;
  if (reserve < 1) return { tone: 'bad', answer: 'No, it would bend for good', detail: factor };
  const ultimateMpa = lowestStrengthMpa(doc, study, 'Ftu');
  const missed = [
    { text: 'against bending for good', reserve: worstReserve(study, yieldMpa, 'yield') },
    { text: 'against breaking', reserve: ultimateMpa === null ? null : worstReserve(study, ultimateMpa, 'ultimate') },
  ].flatMap(({ text, reserve: found }) =>
    found !== null && found.value < found.required
      ? [`It has ${formatSignificant(found.value, 3)} ${text}, ${formatSignificant(found.required, 3)} is required.`]
      : [],
  );
  if (missed.length > 0) return { tone: 'bad', answer: MISSES_FACTOR, detail: `${missed.join(' ')} ${factor}` };
  if (reserve < COMFORTABLE_RESERVE) return { tone: 'warn', answer: 'It holds, with little reserve', detail: factor };
  return { tone: 'ok', answer: 'Yes, it holds', detail: factor };
}

function bucklingVerdict(study: AnalysisCase): Verdict | null {
  // A negative factor buckles under the reversed load: the smallest magnitude still says how close folding is.
  const factors = (study.results?.bucklingFactors ?? []).filter((factor) => factor > 0);
  const [first] = [...factors].sort((a, b) => a - b);
  if (first === undefined) return null;
  const detail = `It folds at ${formatSignificant(first)} times the applied load.`;
  if (first < 1) return { tone: 'bad', answer: 'Yes, it would buckle', detail };
  return first < COMFORTABLE_RESERVE
    ? { tone: 'warn', answer: 'It does not buckle, but it is close', detail }
    : { tone: 'ok', answer: 'No, it does not buckle', detail };
}

function vibrationVerdict(study: AnalysisCase): Verdict | null {
  const frequencies = study.results?.frequenciesHz ?? [];
  if (frequencies.length === 0) return null;
  // Free-free modes at (nearly) zero are the part drifting, not vibrating.
  const first = firstElasticFrequencyHz(frequencies);
  if (first === undefined)
    return {
      tone: 'warn',
      answer: 'No vibration found yet',
      detail: 'Nothing holds the part, so these modes are only the part moving freely. Run the study again to find its first vibration.',
    };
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

/** The strength answer rests on a peak that is no real value: neither a yes nor a no. */
function atSharpCorner(verdict: Verdict): Verdict {
  return {
    tone: 'warn',
    answer: 'Not certain: the peak is at a sharp inner corner',
    detail: `The stress there keeps rising with every finer mesh, so it is not a real value. Give the corner its real radius, or check the mesh. ${verdict.detail}`,
  };
}

/** A good answer from a run that fails a check (a mesh too coarse for bending…) is not an answer yet. */
function unlessProblems(verdict: Verdict, problems: number): Verdict {
  if (problems === 0) return verdict;
  const reassuring = verdict.tone === 'ok' || verdict.tone === 'warn';
  return {
    tone: reassuring ? 'warn' : verdict.tone,
    answer: reassuring ? 'Not certain yet: a check failed' : verdict.answer,
    detail: `${verdict.detail} See Checks before relying on it.`,
  };
}

type Finding = Pick<CheckItemView, 'code' | 'severity'>;

const has = (items: readonly Finding[], code: string): boolean => items.some((item) => item.code === code);

/** `items` = the findings of check_analysis for the case. */
export function studyVerdict(doc: CadDocument, study: AnalysisCase, items: readonly Finding[] = []): Verdict | null {
  const found = answerOf(doc, study);
  if (found === null) return null;
  if (has(items, SHARP_CORNER)) return atSharpCorner(found);
  // A missed factor is the answer, not a doubt about it.
  const missesFactor = has(items, 'FEA_MS_NEGATIVE');
  const answer = missesFactor && found.tone !== 'bad' ? { ...found, tone: 'bad' as const, answer: MISSES_FACTOR } : found;
  return unlessProblems(answer, blockingProblems(items.filter((item) => item.code !== 'FEA_MS_NEGATIVE')));
}

export function AnalysisVerdict({
  analysisCase,
  document,
  items,
}: {
  analysisCase: AnalysisCase;
  document: CadDocument;
  items: readonly CheckItemView[];
}): React.ReactElement | null {
  const verdict = studyVerdict(document, analysisCase, items);
  const { start, disabledReason } = useFeaRun(analysisCase.id);
  if (verdict === null) return null;
  return (
    <div className={classNames('analysis__verdict', `analysis__verdict--${verdict.tone}`)} data-testid="analysis-verdict">
      <strong>{verdict.answer}</strong>
      <p>{verdict.detail}</p>
      {has(items, SHARP_CORNER) && (
        <button
          type="button"
          className="btn btn--sm"
          data-testid="analysis-verdict-mesh-check"
          disabled={disabledReason !== null}
          title={disabledReason ?? 'Solves the study on three meshes, to see whether the stress still rises'}
          onClick={() => runCheckAction({ kind: 'mesh-check', label: 'Check the mesh' }, analysisCase, start)}
        >
          Check the mesh
        </button>
      )}
    </div>
  );
}
