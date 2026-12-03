import { describe, expect, it } from 'vitest';
import { serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { MAX_EXPRESSION_LENGTH, MAX_LIMIT_STATES, MAX_RANDOM_VARIABLES } from '@cae/reliability/limits';
import { reliabilityErrors, reliabilityOf } from '@cae/reliability/model';
import { isStudyFailure } from '@cae/reliability/context';
import { reliabilityResult } from '@cae/reliability/resultHash';
import { massModel } from './responses.support';
import { code, data, modelDoc, normal, type Json } from './support';

/** g = R - 200 - Σ 0.01 v_i² over `count` variables: curved, so SORM differs from FORM. */
function quadraticModel(count: number): CadDocument {
  const others = Array.from({ length: count - 1 }, (_, i) => `v${i}`);
  return modelDoc(
    [normal('R', 300, 30), ...others.map((name) => normal(name, 1, 0.1))],
    `R - 200 - ${others.map((v) => `0.01*${v}*${v}`).join(' - ')}`,
  );
}

const rawSlice = (doc: CadDocument): Json => (JSON.parse(serializeDocument(doc)) as { document: Json }).document;

describe('PRB-DIM-CAP: at most MAX_RANDOM_VARIABLES random variables', () => {
  const full = quadraticModel(MAX_RANDOM_VARIABLES);

  it('runs FORM + SORM over the full dimension (n = 100) to a finite SORM Pf', () => {
    const result = execute(full, 'run_reliability_study', { limitState: 'g', methods: ['form', 'sorm'] });
    const sorm = data(result)['sorm'] as Json;
    expect(sorm['curvatures']).toHaveLength(MAX_RANDOM_VARIABLES - 1);
    expect(Number.isFinite(sorm['pfSorm'])).toBe(true);
    expect(sorm['pfSorm'] as number).toBeGreaterThan(sorm['pfForm'] as number);
  });

  it('refuses a new variable beyond the cap with PRB_MODEL_TOO_LARGE, unchanged and pure', () => {
    const before = JSON.stringify(full);
    const refused = execute(full, 'define_random_variable', {
      name: 'extra',
      unit: 'MPa',
      distribution: { kind: 'normal', mean: 1, sd: 0.1 },
    });
    expect(code(refused)).toBe('PRB_MODEL_TOO_LARGE');
    expect(refused.document).toBe(full);
    expect(refused.affected).toEqual([]);
    expect(refused.summary).toContain(`at most ${MAX_RANDOM_VARIABLES}`);
    expect(JSON.stringify(full)).toBe(before);
  });

  it('still replaces an existing variable at the cap', () => {
    const replaced = execute(full, 'define_random_variable', {
      name: 'v0',
      unit: 'MPa',
      distribution: { kind: 'normal', mean: 1, sd: 0.2 },
    });
    expect(replaced.error).toBeUndefined();
    expect(replaced.summary).toContain('Replaced');
    expect(reliabilityOf(replaced.document).variableOrder).toHaveLength(MAX_RANDOM_VARIABLES);
  });

  it('load_document refuses a file with more variables or a longer variableOrder', () => {
    const raw = rawSlice(full);
    const slice = raw['probabilistic'] as { variables: Record<string, Json>; variableOrder: string[] };
    const template = slice.variables['v0'] as Json;
    const extra = { ...slice.variables, extra: { ...template, name: 'extra', id: 'rv-x' } };
    const withExtra = { ...raw, probabilistic: { ...slice, variables: extra, variableOrder: [...slice.variableOrder, 'extra'] } };
    const longOrder = { ...raw, probabilistic: { ...slice, variableOrder: [...slice.variableOrder, 'R'] } };
    for (const document of [withExtra, longOrder]) {
      expect(reliabilityErrors(document)[0]).toBe(
        `probabilistic holds ${MAX_RANDOM_VARIABLES + 1} random variables (at most ${MAX_RANDOM_VARIABLES})`,
      );
      const empty = createEmptyDocument();
      const loaded = execute(empty, 'load_document', { json: JSON.stringify({ format: 'llull-document', version: 3, document }) });
      expect(loaded.document).toBe(empty);
      expect(loaded.summary).toContain('random variables');
    }
    expect(reliabilityErrors(raw)).toEqual([]);
  });
});

describe('PRB-DIM-CAP review: the other unbounded paths', () => {
  it('refuses a response-backed study whose worst-case evaluations exceed 20000, before running it (run and re-run behind an acceptance)', () => {
    const { doc } = massModel();
    // FORM at 1000 iterations: 1 + 6 + 1000 x 17 = 17007 evaluations, plus 5000 Monte Carlo samples
    const params = { limitState: 'mass_budget', methods: ['form', 'mc'], maxIterations: 1000, samples: 5000, seed: 1 };
    const refused = execute(doc, 'run_reliability_study', params);
    expect(code(refused)).toBe('PRB_BUDGET_EXCEEDED');
    expect(refused.summary).toContain('22007 registry evaluations');
    expect(refused.document).toBe(doc);
    const rerun = reliabilityResult(
      doc,
      'mass_budget',
      { methods: ['form', 'mc'], sampling: 'lhs', maxIterations: 1000, tolerance: 1e-8 },
      1,
      5000,
      undefined,
    );
    expect(isStudyFailure(rerun) ? rerun.code : 'ran').toBe('PRB_BUDGET_EXCEEDED');
    const fits = execute(doc, 'run_reliability_study', { limitState: 'mass_budget', methods: ['form', 'sorm'], maxIterations: 1000 });
    expect(fits.error, fits.summary).toBeUndefined();
  });

  it('an expression-only limit state has no evaluation budget beyond the sample caps', () => {
    const result = execute(quadraticModel(5), 'run_reliability_study', { limitState: 'g', methods: ['form', 'sorm'], maxIterations: 1000 });
    expect(result.error).toBeUndefined();
  });

  it('response_surface_study refuses a quadratic too large to fit and sample', () => {
    const doc = quadraticModel(30);
    const refused = execute(doc, 'response_surface_study', { limitState: 'g', points: 1500, seed: 1 });
    expect(code(refused)).toBe('PRB_BUDGET_EXCEEDED');
    expect(refused.summary).toContain('496 terms');
    expect(refused.document).toBe(doc);
    const small = execute(quadraticModel(4), 'response_surface_study', { limitState: 'g', points: 60, seed: 1 });
    expect(small.error, small.summary).toBeUndefined();
  });

  it('define_limit_state and load refuse an expression longer than MAX_EXPRESSION_LENGTH', () => {
    const doc = quadraticModel(2);
    const long = `R - 200${' + 0'.repeat(MAX_EXPRESSION_LENGTH / 4)}`;
    const refused = execute(doc, 'define_limit_state', { name: 'h', expression: long, unit: 'MPa' });
    expect(code(refused)).toBe('PRB_EXPRESSION_INVALID');
    expect(refused.document).toBe(doc);
    expect(
      execute(doc, 'define_limit_state', { name: 'h', expression: long.slice(0, MAX_EXPRESSION_LENGTH), unit: 'MPa' }).error,
    ).toBeUndefined();
    const raw = rawSlice(doc);
    const slice = raw['probabilistic'] as { limitStates: Record<string, Json> };
    const edited = { ...raw, probabilistic: { ...slice, limitStates: { g: { ...slice.limitStates['g'], expression: long } } } };
    expect(reliabilityErrors(edited)).toEqual(["limit state 'g' is malformed"]);
  });

  it('check_probabilistic budgets a response-backed FORM before running it (error item, no evaluation)', () => {
    const { doc } = massModel();
    const fits = execute(doc, 'check_probabilistic', { limitState: 'mass_budget' });
    expect(JSON.stringify(fits.data)).not.toContain('PRB_BUDGET_EXCEEDED');
    // FORM (1 + 6 + 100 x 17 = 1707) + 19 000 Monte Carlo samples > 20 000
    const over = execute(doc, 'check_probabilistic', { limitState: 'mass_budget', seed: 1, samples: 19_000 });
    expect(JSON.stringify(over.data)).toContain('PRB_BUDGET_EXCEEDED');
    expect(JSON.stringify(over.data)).toContain('20707 registry evaluations');
  });

  it('define_limit_state refuses a new limit state beyond MAX_LIMIT_STATES; load refuses more', () => {
    let doc = quadraticModel(2);
    for (let i = 1; i < MAX_LIMIT_STATES; i++)
      doc = execute(doc, 'define_limit_state', { name: `h${i}`, expression: 'R - 100', unit: 'MPa' }).document;
    expect(reliabilityOf(doc).limitStateOrder).toHaveLength(MAX_LIMIT_STATES);
    const refused = execute(doc, 'define_limit_state', { name: 'extra', expression: 'R - 100', unit: 'MPa' });
    expect(code(refused)).toBe('PRB_MODEL_TOO_LARGE');
    expect(refused.document).toBe(doc);
    expect(execute(doc, 'define_limit_state', { name: 'h1', expression: 'R - 90', unit: 'MPa' }).error).toBeUndefined();
    const raw = rawSlice(doc);
    const slice = raw['probabilistic'] as { limitStates: Record<string, Json>; limitStateOrder: string[] };
    const more = {
      ...raw,
      probabilistic: {
        ...slice,
        limitStates: { ...slice.limitStates, extra: { ...slice.limitStates['g'], name: 'extra' } },
        limitStateOrder: [...slice.limitStateOrder, 'extra'],
      },
    };
    expect(reliabilityErrors(more)).toEqual([`probabilistic holds ${MAX_LIMIT_STATES + 1} limit states (at most ${MAX_LIMIT_STATES})`]);
  });

  it('check_probabilistic keeps ONE response budget over all its limit states: the later ones are skipped by name', () => {
    let { doc } = massModel();
    const names = Array.from({ length: 11 }, (_, k) => `mass_${k}`);
    for (const name of names) doc = execute(doc, 'define_limit_state', { name, expression: '23 - mass', unit: 'g' }).document;
    // each FORM is bounded at 1 + 6 + 100 x 17 = 1707 evaluations: 11 fit (18777), the 12th would reach 20484
    const checked = execute(doc, 'check_probabilistic', {});
    const items = (checked.data as { items: { code: string; ids: string[]; message: string }[] }).items;
    const over = items.filter((entry) => entry.code === 'PRB_BUDGET_EXCEEDED');
    expect(over.map((entry) => entry.ids)).toEqual([['mass_10']]);
    expect(over[0]?.message).toContain('already use 18777');
  });

  it('check_probabilistic refuses samples x limit states above the sampling cap before running', () => {
    let doc = quadraticModel(2);
    doc = execute(doc, 'define_limit_state', { name: 'h', expression: 'R - 100', unit: 'MPa' }).document;
    const refused = execute(doc, 'check_probabilistic', { seed: 1, samples: 1_500_000 });
    expect(code(refused)).toBe('PRB_BUDGET_EXCEEDED');
    expect(refused.document).toBe(doc);
  });
});
