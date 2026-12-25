import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';

function withStudy(): { doc: CadDocument; id: string } {
  const created = execute(createEmptyDocument(), 'create_analysis', { name: 'arm', analysisType: 'static' });
  return { doc: created.document, id: created.affected[0]! };
}

describe('set_safety_factors', () => {
  it('changes the factors of an existing analysis with one number, or with both', () => {
    const { doc, id } = withStudy();
    const one = execute(doc, 'set_safety_factors', { analysisId: id, factor: 2 });
    expect(one.affected).toEqual([id]);
    expect(one.document.analysis?.cases[id]?.factors).toEqual({ ultimate: 2, yield: 2, extra: [] });
    const extra = [{ name: 'fitting', value: 1.15, justification: 'CS 25.625' }];
    const both = execute(one.document, 'set_safety_factors', { analysisId: id, factors: { ultimate: 3, yield: 1.5, extra } });
    expect(both.document.analysis?.cases[id]?.factors).toEqual({ ultimate: 3, yield: 1.5, extra });
    expect(both.summary).toContain('1 extra');
  });

  it('is pure', () => {
    const { doc, id } = withStudy();
    const before = structuredClone(doc);
    execute(doc, 'set_safety_factors', { analysisId: id, factor: 2 });
    expect(doc).toEqual(before);
  });

  it.each([
    ['no factor', {}, 'FEA_FACTOR_INVALID'],
    ['both forms', { factor: 2, factors: { ultimate: 2, yield: 2 } }, 'FEA_FACTOR_INVALID'],
    ['a factor below 1', { factor: 0.9 }, 'FEA_FACTOR_INVALID'],
    ['a yield factor below 1', { factors: { ultimate: 1.5, yield: 0.5 } }, 'FEA_FACTOR_INVALID'],
    ['an unknown analysis', { analysisId: 'an-9.9', factor: 2 }, 'FEA_ANALYSIS_NOT_FOUND'],
  ])('refuses %s and leaves the document alone', (_name, params, code) => {
    const { doc, id } = withStudy();
    const result = execute(doc, 'set_safety_factors', { analysisId: id, ...params });
    expect(result.document).toBe(doc);
    expect(result.summary).toContain(code);
  });
});
