/**
 * 14 FLL-M3 with the real solver: a printed bar (2 x 1 x 1 mm, 6 tetrahedra) pulled by a prescribed end displacement of 0.002 mm (strain 1e-3), the deck of
 * set_print_idealization solved by CalculiX. Oracle (the FRD carries 6 significant digits, tolerance 1e-5): the uniaxial stress is E_direction x strain, with E_direction the homogenised modulus of the coupon
 * direction the pull follows: build axis z -> the in-plane (XY) modulus, build axis x -> the build-direction (Z) modulus; their ratio is the coupon ratio 0.75.
 * Skipped without CalculiX (LLULL_CCX or ccx on the PATH).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { writeInp } from '@cae/decks/inpWriter';
import { parseFrd } from '@cae/results/frdReader';
import { requireTool } from '../../requireTool';
import { X0_NODES, X2_NODES, barDocument, barMesh } from './deckFixtures';
import { BAR_PRINT, recordCoupon } from './printFixtures';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';

const CCX = process.env['LLULL_CCX'] ?? 'ccx';
const hasCcx = spawnSync(CCX, ['-v']).error === undefined;

/** Mean axial stress (MPa) of the printed bar pulled along x with build direction `layerAxis` (and the written deck). */
function pulled(layerAxis: readonly number[]): { stress: number[]; deck: string } {
  const solved = pulledRows(layerAxis);
  return { stress: solved.stress.map((row) => row[0] ?? NaN), deck: solved.deck };
}

function pulledRows(layerAxis: readonly number[]): { stress: number[][]; deck: string } {
  const bar = barDocument();
  const printed = execute(bar.doc, 'set_print_idealization', { analysisId: bar.analysisId, entityId: bar.boxId, ...BAR_PRINT, layerAxis });
  if (printed.rejected === true) throw new Error(printed.summary);
  const pull = execute(printed.document, 'add_fea_constraint', {
    analysisId: bar.analysisId,
    name: 'pull',
    kind: 'displacement',
    dofs: { ux: 0.002 },
    target: { entityId: bar.boxId, facesNear: [[2, 0.5, 0.5]] },
  });
  const sets = {
    [`C_${bar.constraints['x0']}`]: X0_NODES,
    [`C_${bar.constraints['nodeA']}`]: [1],
    [`C_${bar.constraints['nodeB']}`]: [3],
    [`C_${pull.affected[0]}`]: X2_NODES,
  };
  return solveDeck(pull.document, bar.analysisId, bar.boxId, sets);
}

/** Writes the deck of `doc` on the bar mesh with the node `sets`, solves it with ccx and returns the stress rows of the FRD (sxx, syy, szz, sxy, syz, szx) and the deck. */
function solveDeck(
  doc: CadDocument,
  analysisId: string,
  boxId: string,
  sets: Record<string, number[]>,
): { stress: number[][]; deck: string } {
  const mesh = barMesh(doc, analysisId, boxId, sets);
  const written = writeInp(doc, analysisId, mesh);
  if (!('text' in written)) throw new Error(`${written.code}: ${written.message}`);
  const dir = mkdtempSync(join(tmpdir(), 'llull-ccx-print-'));
  try {
    writeFileSync(join(dir, 'job.inp'), written.text);
    const ran = spawnSync(CCX, ['-i', 'job'], { cwd: dir, encoding: 'utf8' });
    if (ran.status !== 0) throw new Error(`ccx failed: ${ran.stdout}\n${ran.stderr}`);
    const steps = parseFrd(readFileSync(join(dir, 'job.frd'), 'utf8'));
    const values = Object.values(steps[0]?.fields['STRESS']?.values ?? {});
    return { stress: values.map((row) => [...row]), deck: written.text };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(requireTool('calculix', hasCcx))('CalculiX on the printed-bar deck', () => {
  const core = 0.4 ** 1.5;
  const factor = 0.5 + 0.5 * core;

  it('a bar pulled in the build plane and one pulled along the build direction give the two homogenised moduli', () => {
    const inPlane = pulled([0, 0, 1]);
    const along = pulled([1, 0, 0]);
    expect(inPlane.stress).toHaveLength(8);
    for (const sigma of inPlane.stress) expect(Math.abs(sigma / (2000 * factor * 0.001) - 1)).toBeLessThan(1e-5);
    for (const sigma of along.stress) expect(Math.abs(sigma / (1500 * factor * 0.001) - 1)).toBeLessThan(1e-5);
    const ratio = (along.stress[0] ?? 0) / (inPlane.stress[0] ?? 1);
    expect(ratio).toBeCloseTo(0.75, 5);
    expect(along.deck).toContain('ORIENTATION=OR_PRT_');
  });

  it('a bar sheared in the xy plane gives the measured shear modulus: G12 for build axis z, G13 = G23 for build axis x (ux = gamma y on every node)', () => {
    const measured = (layerAxis: readonly number[]): number[][] => {
      const bar = barDocument({ supports: false });
      const coupons = recordCoupon(
        recordCoupon(bar.doc, 'g-xy', 0.4, 'xy', 800, 'gyroid', 0.5, { shear: { plane: 'xy', modulus: { value: 700, unit: 'MPa' } } }),
        'g-xz',
        0.4,
        'z',
        500,
        'gyroid',
        0.5,
        { shear: { plane: 'xz', modulus: { value: 400, unit: 'MPa' } } },
      );
      const printed = execute(coupons, 'set_print_idealization', {
        analysisId: bar.analysisId,
        entityId: bar.boxId,
        ...BAR_PRINT,
        layerAxis,
        measured: { shearXy: 'g-xy', shearXz: 'g-xz' },
      });
      if (printed.rejected === true) throw new Error(printed.summary);
      const fix = (doc: CadDocument, name: string, y: number, ux: number): CommandResult =>
        execute(doc, 'add_fea_constraint', {
          analysisId: bar.analysisId,
          name,
          kind: 'displacement',
          dofs: { ux, uy: 0, uz: 0 },
          target: { entityId: bar.boxId, facesNear: [[1, y, 0.5]] },
        });
      const low = fix(printed.document, 'low', 0, 0);
      const high = fix(low.document, 'high', 1, 0.002);
      const sets = { [`C_${low.affected[0]}`]: [1, 2, 5, 6], [`C_${high.affected[0]}`]: [3, 4, 7, 8] };
      return solveDeck(high.document, bar.analysisId, bar.boxId, sets).stress;
    };
    const inPlane = measured([0, 0, 1]);
    const through = measured([1, 0, 0]);
    expect(inPlane).toHaveLength(8);
    for (const row of inPlane) expect(Math.abs((row[3] ?? 0) / (700 * 0.002) - 1)).toBeLessThan(1e-5);
    for (const row of through) expect(Math.abs((row[3] ?? 0) / (400 * 0.002) - 1)).toBeLessThan(1e-5);
  });
});
