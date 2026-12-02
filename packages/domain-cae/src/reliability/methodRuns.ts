/** The reliability methods of one limit state run together (run_reliability_study and the re-run behind an acceptance share it). */

import type { StudyContext } from './context';
import { importanceStudy } from './importanceStudy';
import { formEvaluationBound, sormEvaluations } from './form';
import { MAX_RESPONSE_EVALUATIONS } from './responseEval';
import { formStudy, fosmStudy, monteCarloStudy } from './studies';
import type { ResultStudy } from './types';

export const DEFAULT_FORM_ITERATIONS = 100;
export const DEFAULT_FORM_TOLERANCE = 1e-8;

export interface MethodStudies {
  readonly pf: Record<string, number | null>;
  /** FORM reliability index, null when neither form nor sorm ran. */
  readonly beta: number | null;
  readonly data: Record<string, unknown>;
  readonly compared: { method: string; value: number | null } | null;
  readonly interval: [number, number] | null;
}

/**
 * Runs every method of `study` on the limit state; options the study omits take their defaults.
 * @invariant deterministic for (context, study, seed, samples); FORM runs once for form and sorm together
 */
export function runMethods(context: StudyContext, study: ResultStudy, seed: number, samples: number): MethodStudies {
  const methods = new Set(study.methods);
  const pf: Record<string, number | null> = {};
  const data: Record<string, unknown> = { limitState: context.limitState.name, unit: context.limitState.unit, reviewRequired: true };
  const iterations = study.maxIterations ?? DEFAULT_FORM_ITERATIONS;
  const tolerance = study.tolerance ?? DEFAULT_FORM_TOLERANCE;
  let compared: { method: string; value: number | null } | null = null;
  let beta: number | null = null;
  if (methods.has('form') || methods.has('sorm')) {
    const form = formStudy(context, methods.has('sorm'), iterations, tolerance);
    beta = form.beta;
    if (methods.has('form')) {
      data['form'] = form.data;
      pf['form'] = form.pf;
    }
    if (methods.has('sorm')) {
      data['sorm'] = form.data;
      pf['sorm'] = form.pfSorm;
    }
    compared = methods.has('form') ? { method: 'FORM', value: form.pf } : { method: 'SORM', value: form.pfSorm };
  }
  let interval: [number, number] | null = null;
  if (methods.has('mc')) {
    const mc = monteCarloStudy(context, study.sampling ?? 'lhs', samples, seed);
    data['monteCarlo'] = mc.data;
    pf['mc'] = mc.pf;
    interval = mc.wilson95;
  }
  if (methods.has('is')) {
    const is = importanceStudy(context, samples, seed, iterations, tolerance);
    data['importanceSampling'] = is.data;
    pf['is'] = is.pf;
  }
  if (methods.has('fosm')) {
    const fosm = fosmStudy(context);
    data['fosm'] = fosm.data;
    pf['fosm'] = fosm.pf;
  }
  return { pf, beta, data, compared, interval };
}

/**
 * Most g evaluations `runMethods` makes for `study` on a limit state of `dimension` variables (FORM at its worst case: every iteration halves the step
 * MAX_HALVINGS times). The budget of a limit state that reads a response, where each evaluation runs registry commands.
 */
function evaluationBound(study: ResultStudy, dimension: number, samples: number): number {
  const methods = new Set(study.methods);
  const form = formEvaluationBound(dimension, study.maxIterations ?? DEFAULT_FORM_ITERATIONS);
  return (
    (methods.has('form') || methods.has('sorm') ? form : 0) +
    (methods.has('sorm') ? sormEvaluations(dimension) : 0) +
    (methods.has('mc') ? samples : 0) +
    (methods.has('is') ? form + samples : 0) +
    (methods.has('fosm') ? 1 + 2 * dimension : 0)
  );
}

/** Why `study` on a limit state that reads a response could exceed MAX_RESPONSE_EVALUATIONS registry evaluations, or null (also null for an expression-only limit state). */
export function responseBudgetIssue(context: StudyContext, study: ResultStudy, samples: number): string | null {
  if (!context.usesResponses) return null;
  const bound = evaluationBound(study, context.variables.length, samples);
  return bound > MAX_RESPONSE_EVALUATIONS
    ? `the limit state reads a response: ${study.methods.join(' + ')} over ${context.variables.length} variable(s) may need ${bound} registry evaluations (FORM counted at maxIterations with every step halved), more than ${MAX_RESPONSE_EVALUATIONS}: lower maxIterations or samples, drop sorm, or bind fewer variables`
    : null;
}

/** Worst-case registry evaluations of `study` on the limit state: `evaluationBound`, or 0 when it reads no response (expression-only). */
export const responseEvaluations = (context: StudyContext, study: ResultStudy, samples: number): number =>
  context.usesResponses ? evaluationBound(study, context.variables.length, samples) : 0;
