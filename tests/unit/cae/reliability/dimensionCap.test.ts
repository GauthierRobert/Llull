import { describe, expect, it } from 'vitest';
import { serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { MAX_RANDOM_VARIABLES, reliabilityErrors, reliabilityOf } from '@cae/reliability/model';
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
