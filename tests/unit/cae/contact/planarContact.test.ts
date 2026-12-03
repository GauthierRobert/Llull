/** PHY-16 M3 review: plane-stress / plane-strain parts of a nonlinear case cannot carry contact surfaces (their face labels mean front / back). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { contactModelLines } from '@cae/contact/deck';
import type { DeckContext } from '@cae/decks/context';
import { caseOf, withCase } from '@cae/shared/access';
import { blocks, must, pairParams } from './support';

describe('contact on plane parts', () => {
  it('add_contact_pair refuses a plane_strain slave part with FEA_PART_INVALID and leaves the document alone', () => {
    const b = blocks();
    const planar = must(b.doc, 'set_part_idealization', {
      analysisId: b.analysisId,
      entityId: b.lower,
      idealization: 'plane_strain',
      thickness: 1,
      sourceFacesNear: [[0.5, 0.5, 0]],
    }).doc;
    const result = execute(planar, 'add_contact_pair', pairParams(b, {}));
    expect(result.rejected).toBe(true);
    expect(result.error?.code).toBe('FEA_PART_INVALID');
    expect(result.document).toBe(planar);
    expect(result.affected).toEqual([]);
  });

  it('the deck refuses a stored pair whose part became a plane part', () => {
    const b = blocks();
    const added = must(b.doc, 'add_contact_pair', pairParams(b, {}));
    const analysis = caseOf(added.doc, b.analysisId);
    if (analysis === undefined) throw new Error('no case');
    const planar = withCase(added.doc, {
      ...analysis,
      parts: { ...analysis.parts, [b.lower]: { kind: 'plane_strain', thickness: 1 } },
    } as typeof analysis);
    const ctx = { analysis: caseOf(planar, b.analysisId), faces: () => [[1, 1]] } as unknown as DeckContext;
    expect(contactModelLines(ctx)).toMatchObject({ code: 'FEA_PART_INVALID' });
  });
});
