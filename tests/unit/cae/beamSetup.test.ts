/** Beam idealization set-up (05 §13.x): set_part_idealization beam from a box / cylinder, its refusals, the load-time validation. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { analysisErrors } from '@cae/model/validate';
import { idealizationErrors } from '@cae/model/validateIdealization';
import { sectionDepth, sectionOfRequest, sectionReach, sectionText } from '@cae/beam/section';
import { barDocument, caseOf, must } from './beamFixtures';

const code = (result: ReturnType<typeof execute>): string | undefined => result.error?.code;

describe('set_part_idealization beam', () => {
  it('reads axis, length and the rectangular section from a box (longest side, larger cross side as the 1-axis) and is pure', () => {
    const { doc, barId, analysisId } = barDocument(null);
    const before = structuredClone(doc);
    const result = execute(doc, 'set_part_idealization', { analysisId, entityId: barId, idealization: 'beam' });
    expect(result.rejected).not.toBe(true);
    expect(doc).toEqual(before);
    expect(result.affected).toEqual([analysisId]);
    expect(result.summary).toContain('beam along (1, 0, 0), length 100, rect 20 x 10 (from the geometry), section 1-axis (0, 0, 1)');
    expect(caseOf(result.document, analysisId).parts[barId]).toEqual({
      kind: 'beam',
      section: { kind: 'rect', width: 20, height: 10 },
      sectionFrom: 'geometry',
      axis: [1, 0, 0],
      orientation: [0, 0, 1],
    });
  });

  it('takes beamOrientation along the other cross side (width 10), an explicit section and a reversed beamAxis', () => {
    const { doc, barId, analysisId } = barDocument(null);
    const swapped = must(doc, 'set_part_idealization', {
      analysisId,
      entityId: barId,
      idealization: 'beam',
      beamOrientation: [0, 1, 0],
      beamAxis: [-1, 0, 0],
    });
    expect(caseOf(swapped, analysisId).parts[barId]).toEqual({
      kind: 'beam',
      section: { kind: 'rect', width: 10, height: 20 },
      sectionFrom: 'geometry',
      axis: [-1, 0, 0],
      orientation: [0, 1, 0],
    });
    const explicit = execute(doc, 'set_part_idealization', {
      analysisId,
      entityId: barId,
      idealization: 'beam',
      beamSection: { kind: 'pipe', outerDiameter: 10, wallThickness: 1 },
      beamOrientation: [0.1, 0, 1],
    });
    expect(caseOf(explicit.document, analysisId).parts[barId]).toMatchObject({
      section: { kind: 'pipe', outerDiameter: 10, wallThickness: 1 },
      orientation: [0, 0, 1],
    });
    const rect = execute(doc, 'set_part_idealization', {
      analysisId,
      entityId: barId,
      idealization: 'beam',
      beamSection: { kind: 'rect', width: 30, height: 10 },
    });
    expect(rect.summary).toContain('WARNING the explicit section differs from the part');
  });

  it('reads a cylinder as a circular beam and warns about a stocky one', () => {
    const { doc, barId, analysisId } = barDocument({}, 'static', 'cylinder');
    const part = caseOf(doc, analysisId).parts[barId];
    expect(part).toMatchObject({ kind: 'beam', section: { kind: 'circ', diameter: 10 } });
    expect(part?.kind === 'beam' ? Math.abs(part.axis[0]) : 0).toBeCloseTo(1, 9);
    const empty = barDocument(null);
    const stocky = execute(empty.doc, 'add_cylinder', { radius: 5, height: 50, axis: [0, 0, 1], position: [0, 0, 0] });
    const id = stocky.affected[0] ?? '';
    const next = execute(stocky.document, 'set_part_idealization', {
      analysisId: empty.analysisId,
      entityId: id,
      idealization: 'beam',
      beamOrientation: [1, 0, 0],
    });
    expect(next.summary).toContain('beam theory is questionable');
    const parallel = execute(stocky.document, 'set_part_idealization', {
      analysisId: empty.analysisId,
      entityId: id,
      idealization: 'beam',
      beamOrientation: [0, 0, 1],
    });
    expect(code(parallel)).toBe('FEA_BEAM_ORIENTATION_INVALID');
    const reversed = execute(stocky.document, 'set_part_idealization', {
      analysisId: empty.analysisId,
      entityId: id,
      idealization: 'beam',
      beamAxis: [0, 0, -1],
    });
    expect(caseOf(reversed.document, empty.analysisId).parts[id]).toMatchObject({ axis: [0, 0, -1] });
    const crooked = execute(stocky.document, 'set_part_idealization', {
      analysisId: empty.analysisId,
      entityId: id,
      idealization: 'beam',
      beamAxis: [1, 0, 0],
    });
    expect(code(crooked)).toBe('FEA_BEAM_AXIS_INVALID');
  });

  it('refuses what is not a straight prism, with named codes, and leaves the document unchanged', () => {
    const { doc, barId, analysisId } = barDocument(null);
    const refuse = (params: Record<string, unknown>, entityId = barId, base = doc): string | undefined => {
      const result = execute(base, 'set_part_idealization', { analysisId, entityId, idealization: 'beam', ...params });
      expect(result.document).toBe(base);
      expect(result.affected).toEqual([]);
      return code(result);
    };
    const sphere = execute(doc, 'add_sphere', { radius: 5 });
    expect(refuse({}, sphere.affected[0], sphere.document)).toBe('FEA_BEAM_NOT_PRISM');
    expect(refuse({ beamAxis: [0, 1, 0, 0] })).toBe('FEA_PARAM_INVALID');
    expect(refuse({ beamOrientation: [0, 0] })).toBe('FEA_PARAM_INVALID');
    expect(refuse({ beamAxis: [1, 1, 0] })).toBe('FEA_BEAM_AXIS_INVALID');
    expect(refuse({ beamOrientation: [1, 1, 0] })).toBe('FEA_BEAM_ORIENTATION_INVALID');
    expect(refuse({ beamSection: { kind: 'rect', width: 5 } })).toBe('FEA_BEAM_SECTION_INVALID');
    expect(refuse({ beamSection: { kind: 'circ', diameter: 5, width: 2 } })).toBe('FEA_BEAM_SECTION_INVALID');
    expect(refuse({ beamSection: { kind: 'pipe', outerDiameter: 5, wallThickness: 3 } })).toBe('FEA_BEAM_SECTION_INVALID');
    expect(refuse({ beamSection: { kind: 'circ', diameter: 80 } })).toBe('FEA_BEAM_NOT_SLENDER');
    expect(refuse({ beamOrientation: [0, 0, 0] })).toBe('FEA_BEAM_ORIENTATION_INVALID');
    const cube = execute(doc, 'add_box', { size: [10, 10, 10] });
    expect(refuse({}, cube.affected[0], cube.document)).toBe('FEA_BEAM_AXIS_AMBIGUOUS');
    expect(refuse({ beamAxis: [0, 1, 0] }, cube.affected[0], cube.document)).toBe('FEA_BEAM_NOT_SLENDER');
    expect(refuse({ beamAxis: [0, 0, 0] })).toBe('FEA_BEAM_AXIS_INVALID');
  });

  it('accepts several beam parts, refuses beams in a case with other idealizations (and the reverse), and in a nonlinear case', () => {
    const { doc, barId, analysisId } = barDocument(null);
    const solid = must(doc, 'set_part_idealization', { analysisId, entityId: barId });
    const second = execute(solid, 'add_box', { size: [100, 10, 20], position: [0, 50, 0], anchor: 'min' });
    const mixed = execute(second.document, 'set_part_idealization', { analysisId, entityId: second.affected[0], idealization: 'beam' });
    expect(code(mixed)).toBe('FEA_BEAM_MIXED_UNSUPPORTED');
    const beam = barDocument();
    const other = execute(beam.doc, 'add_box', { size: [100, 10, 20], position: [0, 50, 0], anchor: 'min' });
    const solidAfter = execute(other.document, 'set_part_idealization', { analysisId: beam.analysisId, entityId: other.affected[0] });
    expect(code(solidAfter)).toBe('FEA_BEAM_MIXED_UNSUPPORTED');
    const bothBeams = execute(other.document, 'set_part_idealization', {
      analysisId: beam.analysisId,
      entityId: other.affected[0],
      idealization: 'beam',
    });
    expect(bothBeams.rejected).not.toBe(true);
    expect(Object.keys(bothBeams.document.analysis?.cases[beam.analysisId]?.parts ?? {})).toHaveLength(2);
    const again = execute(beam.doc, 'set_part_idealization', { analysisId: beam.analysisId, entityId: beam.barId, idealization: 'beam' });
    expect(again.rejected).not.toBe(true);
    const nonlinear = barDocument(null, 'nonlinear_static');
    expect(
      code(
        execute(nonlinear.doc, 'set_part_idealization', {
          analysisId: nonlinear.analysisId,
          entityId: nonlinear.barId,
          idealization: 'beam',
        }),
      ),
    ).toBe('FEA_PART_INVALID');
  });
});

describe('beam orientation variants', () => {
  it('keeps the sign of beamOrientation and projects a cylinder orientation normal to its axis', () => {
    const { doc, barId, analysisId } = barDocument(null);
    const negative = must(doc, 'set_part_idealization', { analysisId, entityId: barId, idealization: 'beam', beamOrientation: [0, -1, 0] });
    expect(caseOf(negative, analysisId).parts[barId]).toMatchObject({
      section: { kind: 'rect', width: 10, height: 20 },
      orientation: [0, -1, 0],
    });
    const round = barDocument(null, 'static', 'cylinder');
    const oblique = must(round.doc, 'set_part_idealization', {
      analysisId: round.analysisId,
      entityId: round.barId,
      idealization: 'beam',
      beamAxis: [1, 0, 0],
      beamOrientation: [3, 0, 2],
    });
    const part = caseOf(oblique, round.analysisId).parts[round.barId];
    expect(part?.kind === 'beam' ? part.orientation.map((value) => Math.abs(value)) : []).toEqual([
      expect.closeTo(0, 9),
      expect.closeTo(0, 9),
      expect.closeTo(1, 9),
    ]);
    const crooked = execute(round.doc, 'set_part_idealization', {
      analysisId: round.analysisId,
      entityId: round.barId,
      idealization: 'beam',
      beamAxis: [0, 0, 1],
    });
    expect(code(crooked)).toBe('FEA_BEAM_AXIS_INVALID');
    expect(
      code(
        execute(round.doc, 'set_part_idealization', {
          analysisId: round.analysisId,
          entityId: round.barId,
          idealization: 'beam',
          beamOrientation: [0, 0, 0],
        }),
      ),
    ).toBe('FEA_BEAM_ORIENTATION_INVALID');
    expect(
      code(
        execute(round.doc, 'set_part_idealization', {
          analysisId: round.analysisId,
          entityId: round.barId,
          idealization: 'beam',
          beamAxis: [0, 0, 0],
        }),
      ),
    ).toBe('FEA_BEAM_AXIS_INVALID');
    const explicit = execute(doc, 'set_part_idealization', {
      analysisId,
      entityId: barId,
      idealization: 'beam',
      beamSection: { kind: 'rect', width: 20, height: 10 },
      beamOrientation: [1, 0, 0],
    });
    expect(code(explicit)).toBe('FEA_BEAM_ORIENTATION_INVALID');
  });
});

describe('beam sections and load-time validation', () => {
  it('describes, sizes and checks sections', () => {
    expect(sectionText({ kind: 'rect', width: 20, height: 10 })).toBe('rect 20 x 10');
    expect(sectionText({ kind: 'circ', diameter: 12 })).toBe('circ diameter 12');
    expect(sectionText({ kind: 'pipe', outerDiameter: 30, wallThickness: 2 })).toBe('pipe outer diameter 30, wall 2');
    expect(sectionDepth({ kind: 'rect', width: 20, height: 10 })).toBe(20);
    expect(sectionDepth({ kind: 'circ', diameter: 12 })).toBe(12);
    expect(sectionDepth({ kind: 'pipe', outerDiameter: 30, wallThickness: 2 })).toBe(30);
    expect(sectionReach({ kind: 'circ', diameter: 12 })).toBe(6);
    expect(sectionReach({ kind: 'pipe', outerDiameter: 10, wallThickness: 1 })).toBeCloseTo(5 * Math.SQRT2, 12);
    expect(sectionReach({ kind: 'rect', width: 6, height: 8 })).toBe(5);
    expect(sectionOfRequest({ kind: 'circ', diameter: 4 })).toEqual({ kind: 'circ', diameter: 4 });
  });

  it('validates stored beams (file data)', () => {
    const good = {
      kind: 'beam',
      sectionFrom: 'given',
      section: { kind: 'rect', width: 2, height: 1 },
      axis: [1, 0, 0],
      orientation: [0, 0, 1],
    };
    expect(idealizationErrors(good, 'p')).toEqual([]);
    expect(idealizationErrors({ ...good, section: { kind: 'pipe', outerDiameter: 4, wallThickness: 1 } }, 'p')).toEqual([]);
    expect(idealizationErrors({ ...good, section: 'I' }, 'p')[0]).toContain('beam section must be');
    expect(idealizationErrors({ ...good, section: { kind: 'rect', width: 0, height: 1 } }, 'p')).toEqual([
      'p: beam section width must be a number > 0',
    ]);
    expect(idealizationErrors({ ...good, section: { kind: 'pipe', outerDiameter: 4, wallThickness: 2 } }, 'p')).toEqual([
      'p: beam section wallThickness must be below the outer radius',
    ]);
    expect(idealizationErrors({ ...good, axis: [2, 0, 0], orientation: 'z' }, 'p')).toHaveLength(2);
    expect(idealizationErrors({ ...good, sectionFrom: 'auto' }, 'p')).toEqual(['p: beam sectionFrom must be geometry or given']);
    expect(idealizationErrors({ ...good, sectionFrom: 'geometry', orientation: [1, 0, 0] }, 'p')).toEqual([
      'p: beam orientation must be normal to the axis',
    ]);
    expect(idealizationErrors({ ...good, orientation: [1, 0, 0] }, 'p')).toEqual([]);
    const { doc, barId, analysisId } = barDocument();
    const raw = JSON.parse(JSON.stringify(doc)) as Record<string, unknown>;
    expect(analysisErrors(raw)).toEqual([]);
    const broken = JSON.parse(JSON.stringify(doc)) as { analysis: { cases: Record<string, { parts: Record<string, unknown> }> } };
    const parts = broken.analysis.cases[analysisId]?.parts ?? {};
    parts[barId] = { ...good, section: { kind: 'circ' } };
    expect(analysisErrors(broken as unknown as Record<string, unknown>)).toEqual([
      expect.stringContaining('beam section diameter must be a number > 0'),
    ]);
  });
});
