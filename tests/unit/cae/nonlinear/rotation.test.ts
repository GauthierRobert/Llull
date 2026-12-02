/** PHY-16 M3: the `rotation` step control (end rotation as per-node boundary values), its validation, stored-form checks and the release (OP=NEW). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { writeInp } from '@cae/decks/inpWriter';
import { keyedTargets } from '@cae/hash/targets';
import { caseOf, withCase } from '@cae/shared/access';
import { nonlinearValueProblems } from '@cae/nonlinear/shape';
import { rotationBoundaryLines, rotationDisplacement } from '@cae/nonlinear/rotationDeck';
import type { DeckContext } from '@cae/decks/context';
import { analysisErrors } from '@cae/model/validate';
import { buildDeckContext } from '@cae/decks/context';
import { nonlinearSteps } from '@cae/nonlinear/deck';
import { checkNonlinearItems } from '@cae/nonlinear/check';
import { X2_NODES, barMesh, mustRun } from '../deckFixtures';
import { nonlinearBar, step } from './support';
import { INCREMENTS, rotatedBar, type Rotated } from './rotationFixture';

const deck = (bar: Rotated, doc: CadDocument = bar.doc): string => {
  const written = writeInp(doc, bar.analysisId, barMesh(doc, bar.analysisId, bar.boxId, bar.sets));
  if (!('text' in written)) throw new Error(`${written.code}: ${written.message}`);
  return written.text;
};

const refusal = (doc: CadDocument, control: Record<string, unknown>): string => {
  const bar = nonlinearBar();
  const ready = mustRun(doc, 'set_nonlinear_controls', { analysisId: bar.analysisId, nlgeom: true });
  const result = execute(ready, 'add_analysis_step', { analysisId: bar.analysisId, name: 'bend', multipliers: {}, control });
  expect(result.rejected, result.summary).toBe(true);
  expect(result.document).toBe(ready);
  expect(result.affected).toEqual([]);
  return result.error?.code ?? '';
};

describe('rotation control: deck', () => {
  it('writes the exact per-node displacements of a 60 degree rotation about z through the origin (uz written as 0 for a solid target), then releases with OP=NEW', () => {
    const text = deck(rotatedBar());
    expect(text).toContain(['*STEP, NLGEOM, INC=50', '*STATIC', '0.1, 1, 0.001, 0.25', '*BOUNDARY, OP=NEW'].join('\n'));
    expect(text).toContain(
      [
        '*BOUNDARY',
        '2, 1, 1, -1',
        '2, 2, 2, 1.73205080757',
        '2, 3, 3, 0',
        '4, 1, 1, -1.86602540378',
        '4, 2, 2, 1.23205080757',
        '4, 3, 3, 0',
        '6, 1, 1, -1',
        '6, 2, 2, 1.73205080757',
        '6, 3, 3, 0',
        '8, 1, 1, -1.86602540378',
        '8, 2, 2, 1.23205080757',
        '8, 3, 3, 0',
        '*NODE FILE',
      ].join('\n'),
    );
    const [, afterRotate = ''] = text.split('** step ');
    const release = text.split('** step ')[2] ?? '';
    expect(afterRotate).not.toContain('OP=NEW\n*BOUNDARY\n1,');
    expect(release).toContain('*BOUNDARY, OP=NEW');
    expect(release.match(/\*BOUNDARY\n/g)).toBeNull();
  });

  it('converts the axis point from document units and writes all three components for a skew axis', () => {
    const bar = rotatedBar({ axisPoint: [0.1, 0, 0] });
    const text = deck(bar, { ...bar.doc, units: 'cm' });
    expect(text).toContain('2, 1, 1, -0.5\n2, 2, 2, 0.866025403784\n');
    const skew = rotatedBar({ axis: [1, 1, 0] });
    const lines = deck(skew).split('\n');
    expect(lines.filter((line) => line.startsWith('2, ')).length).toBeGreaterThanOrEqual(3);
    expect(deck(rotatedBar({ axis: [1, 1e-16, 0] }))).toContain('2, 3, 3, ');
    expect(deck(rotatedBar({ axis: [0, 0, 1 + 1e-16] }))).toContain('2, 3, 3, 0');
  });

  it('continues a rotation across steps whatever the pivot (no OP=NEW) and resets when the next step drives something else', () => {
    const bar = rotatedBar();
    const withoutRelease = mustRun(bar.doc, 'delete_analysis_step', { analysisId: bar.analysisId, stepId: bar.release });
    const next = (axis: readonly number[], axisPoint: readonly number[] = [0, 0, 0]): CadDocument =>
      step(withoutRelease, 'add_analysis_step', {
        analysisId: bar.analysisId,
        name: 'more',
        multipliers: {},
        control: {
          kind: 'rotation',
          target: { entityId: bar.boxId, facesNear: [[2, 0.5, 0.5]] },
          axisPoint,
          axis,
          angleDeg: 90,
          ...INCREMENTS,
        },
      }).doc;
    const sets = (doc: CadDocument): Record<string, number[]> => {
      const stepId = caseOf(doc, bar.analysisId)?.nonlinear?.stepOrder.at(-1) ?? '';
      return { ...bar.sets, [`S_${stepId}`]: X2_NODES };
    };
    const written = (doc: CadDocument): string[] => {
      const text = writeInp(doc, bar.analysisId, barMesh(doc, bar.analysisId, bar.boxId, sets(doc)));
      if (!('text' in text)) throw new Error(text.message);
      return text.text.split('** step ').slice(1);
    };
    expect(written(next([0, 0, 1]))[1]).not.toContain('OP=NEW');
    expect(written(next([0, 0, 2]))[1]).not.toContain('OP=NEW');
    expect(written(next([0, 0, -1], [1, 5, 0]))[1]).not.toContain('OP=NEW');
    expect(written(next([1, 0, 0]))[1]).not.toContain('OP=NEW');
    const displaced = step(withoutRelease, 'add_analysis_step', {
      analysisId: bar.analysisId,
      name: 'push',
      multipliers: {},
      control: { kind: 'displacement', target: { entityId: bar.boxId, facesNear: [[2, 0.5, 0.5]] }, dof: 'ux', value: 0.1, ...INCREMENTS },
    }).doc;
    expect(written(displaced)[1]).toContain('OP=NEW');
  });

  it('refuses the deck when the target has no node in the mesh', () => {
    const bar = rotatedBar();
    const written = writeInp(
      bar.doc,
      bar.analysisId,
      barMesh(bar.doc, bar.analysisId, bar.boxId, { ...bar.sets, [`S_${bar.rotate}`]: [] }),
    );
    expect(written).toMatchObject({ code: 'FEA_TARGET_UNRESOLVED' });
  });

  it('keys the target of a rotation step like a displacement one and refuses nothing for the identity', () => {
    const bar = rotatedBar();
    expect(keyedTargets(caseOf(bar.doc, bar.analysisId)!).map((target) => target.key)).toContain(`S_${bar.rotate}`);
    expect(rotationDisplacement([2, 1, 3], [0, 0, 0], [0, 0, 1], 0).map(Math.abs)).toEqual([0, 0, 0]);
    const turned = rotationDisplacement([1, 0, 5], [0, 0, 0], [0, 0, 1], Math.PI / 2);
    expect(turned[0]).toBeCloseTo(-1, 12);
    expect(turned[1]).toBeCloseTo(1, 12);
    expect(turned[2]).toBe(0);
  });
});

describe('rotation control: validation', () => {
  const base = {
    kind: 'rotation',
    target: { entityId: 'x', facesNear: [[2, 0.5, 0.5]] },
    axisPoint: [0, 0, 0],
    axis: [0, 0, 1],
    angleDeg: 30,
    ...INCREMENTS,
  };
  const withBox = (override: Record<string, unknown>): { doc: CadDocument; control: Record<string, unknown> } => {
    const bar = nonlinearBar();
    return { doc: bar.doc, control: { ...base, target: { entityId: bar.boxId, facesNear: [[2, 0.5, 0.5]] }, ...override } };
  };

  it('stores a valid rotation and echoes it in the summary', () => {
    const bar = nonlinearBar();
    const ready = mustRun(bar.doc, 'set_nonlinear_controls', { analysisId: bar.analysisId, nlgeom: true });
    const added = execute(ready, 'add_analysis_step', {
      analysisId: bar.analysisId,
      name: 'bend',
      multipliers: {},
      control: withBox({}).control,
    });
    expect(added.rejected).not.toBe(true);
    const stored = caseOf(added.document, bar.analysisId)?.nonlinear?.steps[added.affected[0] ?? ''];
    expect(stored?.control).toMatchObject({ kind: 'rotation', angleDeg: 30, axis: [0, 0, 1] });
    expect(added.summary).toContain('rotation control 30 deg about [0, 0, 1]');
  });

  it.each([
    ['zero axis', { axis: [0, 0, 0] }],
    ['angle above one turn', { angleDeg: 400 }],
    ['angle below minus one turn', { angleDeg: -361 }],
    ['bad increments', { initialIncrement: 2 }],
  ])('refuses %s with NLS_CONTROL_INVALID', (_name, override) => {
    const { doc, control } = withBox(override);
    expect(refusal(doc, control)).toBe('NLS_CONTROL_INVALID');
  });

  it('refuses an unresolved target and rejects a missing axis as invalid params', () => {
    const { doc, control } = withBox({});
    expect(refusal(doc, { ...control, target: { entityId: 'nope', facesNear: [[0, 0, 0]] } })).toBe('FEA_TARGET_UNRESOLVED');
    const { axis: _axis, ...noAxis } = control;
    const bar = nonlinearBar();
    const ready = mustRun(bar.doc, 'set_nonlinear_controls', { analysisId: bar.analysisId, nlgeom: true });
    const result = execute(ready, 'add_analysis_step', { analysisId: bar.analysisId, name: 'bend', multipliers: {}, control: noAxis });
    expect(result.rejected).toBe(true);
    expect(result.document).toBe(ready);
  });

  it('is pure and replaces a stored control through update_analysis_step', () => {
    const bar = rotatedBar();
    const before = JSON.stringify(bar.doc);
    const updated = execute(bar.doc, 'update_analysis_step', {
      analysisId: bar.analysisId,
      stepId: bar.rotate,
      control: { ...withBox({}).control, target: { entityId: bar.boxId, facesNear: [[2, 0.5, 0.5]] }, angleDeg: 45 },
    });
    expect(JSON.stringify(bar.doc)).toBe(before);
    expect(caseOf(updated.document, bar.analysisId)?.nonlinear?.steps[bar.rotate]?.control).toMatchObject({
      kind: 'rotation',
      angleDeg: 45,
    });
  });

  it('checks the stored form of a loaded file', () => {
    const stored = (control: Record<string, unknown>): string[] =>
      nonlinearValueProblems(
        {
          nlgeom: true,
          convergence: { name: 'ccx_default' },
          outputIncrements: 'all',
          steps: { s: { name: 'n', amplitude: 'ramp', multipliers: {}, control: { kind: 'rotation', ...INCREMENTS, ...control } } },
        },
        'nonlinear',
      );
    const good = { axisPoint: [0, 0, 0], axis: [0, 1, 0], angleDeg: -90 };
    expect(stored(good)).toEqual([]);
    expect(stored({ ...good, axis: [0, 0, 0] })[0]).toContain('rotation axis');
    expect(stored({ ...good, axisPoint: [0, 0] })[0]).toContain('axisPoint');
    expect(stored({ ...good, angleDeg: Number.NaN })[0]).toContain('angleDeg');
    expect(stored({ ...good, angleDeg: 720 })[0]).toContain('angleDeg');
  });
});

describe('plane-strain parts in a nonlinear_static case (PHY-16 M3)', () => {
  it('accepts plane_strain, still refuses shells', () => {
    const bar = nonlinearBar();
    const slab = execute(bar.doc, 'add_box', { size: [2, 1, 1], position: [0, 0, 0], anchor: 'min' });
    const planar = execute(slab.document, 'set_part_idealization', {
      analysisId: bar.analysisId,
      entityId: slab.affected[0],
      idealization: 'plane_strain',
      thickness: 1,
      sourceFacesNear: [[1, 0.5, 0]],
    });
    expect(planar.rejected, planar.summary).not.toBe(true);
    expect(caseOf(planar.document, bar.analysisId)?.parts[slab.affected[0] ?? '']?.kind).toBe('plane_strain');
    const shell = execute(bar.doc, 'set_part_idealization', {
      analysisId: bar.analysisId,
      entityId: bar.boxId,
      idealization: 'shell',
      thickness: 1,
    });
    expect(shell.rejected).toBe(true);
    expect(shell.document).toBe(bar.doc);
    expect(shell.summary).toContain('shell parts are not built');
  });
});

describe('plane targets and the rest of the review fixes', () => {
  const planeDoc = (): { doc: CadDocument; analysisId: string; slab: string } => {
    const bar = nonlinearBar();
    const slab = execute(bar.doc, 'add_box', { size: [2, 1, 1], position: [0, 0, 0], anchor: 'min' });
    const planar = mustRun(slab.document, 'set_part_idealization', {
      analysisId: bar.analysisId,
      entityId: slab.affected[0],
      idealization: 'plane_strain',
      thickness: 1,
      sourceFacesNear: [[1, 0.5, 0]],
    });
    return {
      doc: mustRun(planar, 'set_nonlinear_controls', { analysisId: bar.analysisId, nlgeom: true }),
      analysisId: bar.analysisId,
      slab: slab.affected[0] ?? '',
    };
  };
  const rotationOf = (slab: string, axis: readonly number[]): Record<string, unknown> => ({
    kind: 'rotation',
    target: { entityId: slab, facesNear: [[2, 0.5, 0]] },
    axisPoint: [0, 0, 0],
    axis,
    angleDeg: 10,
    ...INCREMENTS,
  });

  it('refuses a rotation of a plane target about an axis that is not z, accepts z', () => {
    const { doc, analysisId, slab } = planeDoc();
    const bad = execute(doc, 'add_analysis_step', { analysisId, name: 'bend', multipliers: {}, control: rotationOf(slab, [1, 0, 0]) });
    expect(bad.rejected).toBe(true);
    expect(bad.error?.code).toBe('NLS_CONTROL_INVALID');
    expect(bad.document).toBe(doc);
    const good = execute(doc, 'add_analysis_step', { analysisId, name: 'bend', multipliers: {}, control: rotationOf(slab, [0, 0, -3]) });
    expect(good.rejected).not.toBe(true);
  });

  it('writes dof 1 and 2 only for a plane target', () => {
    const lines = rotationBoundaryLines(
      {
        analysis: { parts: { slab: { kind: 'plane_strain' } } },
        mesh: { nodes: [[7, 2, 0.5, 0]], nodeSets: { S_s: [7] } },
        lengthToAnalysis: 1,
      } as unknown as DeckContext,
      's',
      { kind: 'rotation', target: { entityId: 'slab' }, axisPoint: [0, 0, 0], axis: [0, 0, 1], angleDeg: 90, ...INCREMENTS },
    );
    expect(lines.map((line) => line.slice(0, 7))).toEqual(['7, 1, 1', '7, 2, 2']);
  });

  it('refuses, in the deck and in check_analysis, a solid rotation about x once the part became plane_strain', () => {
    const { doc, analysisId, slab } = planeDoc();
    const solid = mustRun(doc, 'set_part_idealization', { analysisId, entityId: slab });
    const stepped = execute(solid, 'add_analysis_step', {
      analysisId,
      name: 'bend',
      multipliers: {},
      control: rotationOf(slab, [1, 0, 0]),
    });
    expect(stepped.rejected, stepped.summary).not.toBe(true);
    const planar = mustRun(stepped.document, 'set_part_idealization', {
      analysisId,
      entityId: slab,
      idealization: 'plane_strain',
      thickness: 1,
      sourceFacesNear: [[1, 0.5, 0]],
    });
    const ctx = buildDeckContext(planar, analysisId, barMesh(planar, analysisId, slab, {}));
    if (ctx === null) throw new Error('no deck context');
    const written = nonlinearSteps(ctx);
    expect(written).toMatchObject({ code: 'NLS_CONTROL_INVALID' });
    expect('message' in written && written.message).toContain('axis parallel to z');
    const items = checkNonlinearItems(planar, caseOf(planar, analysisId)!);
    expect(items.some((entry) => entry.code === 'NLS_CONTROL_INVALID' && entry.message.includes('parallel to z'))).toBe(true);
  });

  it('refuses a rotation next to an imperfection and a shell or beam part of a nonlinear case at load', () => {
    const bar = rotatedBar();
    const base = caseOf(bar.doc, bar.analysisId);
    if (base?.nonlinear === undefined) throw new Error('no nonlinear slice');
    const imperfection = {
      id: 'imp',
      fromAnalysisId: 'bk',
      sourceResultsHash: 'a'.repeat(64),
      amplitudeSource: 'test input',
      modes: [{ mode: 1, amplitude: 0.5, factor: 4.5 }],
    };
    const withImperfection = withCase(bar.doc, {
      ...base,
      nonlinear: { ...base.nonlinear, imperfections: { imp: imperfection }, imperfectionOrder: ['imp'] },
    } as unknown as typeof base);
    const ctx = buildDeckContext(withImperfection, bar.analysisId, barMesh(withImperfection, bar.analysisId, bar.boxId, bar.sets));
    if (ctx === null) throw new Error('no deck context');
    const written = nonlinearSteps(ctx);
    expect(written).toMatchObject({ code: 'NLS_CONTROL_INVALID' });
    expect('message' in written && written.message).toContain('cannot be combined with an imperfection');
    const items = checkNonlinearItems(withImperfection, caseOf(withImperfection, bar.analysisId)!);
    expect(items.some((entry) => entry.code === 'NLS_CONTROL_INVALID' && entry.message.includes('imperfection'))).toBe(true);
    const shell = JSON.parse(JSON.stringify(bar.doc)) as { analysis: { cases: Record<string, { parts: Record<string, unknown> }> } };
    const parts = shell.analysis.cases[bar.analysisId]?.parts;
    if (parts === undefined) throw new Error('no parts');
    parts[bar.boxId] = { kind: 'shell', thickness: 1, offset: 0 };
    expect(analysisErrors(shell as unknown as Record<string, unknown>).some((error) => error.includes('is a shell'))).toBe(true);
    parts[bar.boxId] = { kind: 'beam' };
    expect(analysisErrors(shell as unknown as Record<string, unknown>).some((error) => error.includes('is a beam part'))).toBe(true);
  });
});
