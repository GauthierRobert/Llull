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
import { BAR_PRINT, MEASURED, withMeasuredCoupons } from './printFixtures';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';

const CCX = process.env['LLULL_CCX'] ?? 'ccx';
const hasCcx = spawnSync(CCX, ['-v']).error === undefined;

/** Solved bar pulled along x (end displacement 0.002 mm) with build direction `layerAxis`; `base` = the bar document, `extra` = more set_print_idealization params (measured coupons). */
function pull(
  layerAxis: readonly number[],
  base: (doc: CadDocument) => CadDocument = (doc) => doc,
  extra: Record<string, unknown> = {},
): Solved {
  const bar = barDocument();
  const printed = execute(base(bar.doc), 'set_print_idealization', {
    analysisId: bar.analysisId,
    entityId: bar.boxId,
    ...BAR_PRINT,
    layerAxis,
    ...extra,
  });
  if (printed.rejected === true) throw new Error(printed.summary);
  const pulled = execute(printed.document, 'add_fea_constraint', {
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
    [`C_${pulled.affected[0]}`]: X2_NODES,
  };
  return solveDeck(pulled.document, bar.analysisId, bar.boxId, sets);
}

/** Mean axial stress (MPa) of the printed bar pulled along x with build direction `layerAxis` (and the written deck). */
function pulled(layerAxis: readonly number[]): { stress: number[]; deck: string } {
  const solved = pull(layerAxis);
  return { stress: solved.stress.map((row) => row[0] ?? NaN), deck: solved.deck };
}

interface Solved {
  /** Stress rows of the FRD (sxx, syy, szz, sxy, syz, szx), one per node. */
  stress: number[][];
  /** Displacement rows [ux, uy, uz] by node id. */
  disp: Record<string, number[]>;
  deck: string;
}

/** Writes the deck of `doc` on the bar mesh with the node `sets`, solves it with ccx and returns the stress rows of the FRD (sxx, syy, szz, sxy, syz, szx) and the deck. */
function solveDeck(doc: CadDocument, analysisId: string, boxId: string, sets: Record<string, number[]>): Solved {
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
    const disp = Object.fromEntries(Object.entries(steps[0]?.fields['DISP']?.values ?? {}).map(([node, row]) => [node, [...row]]));
    return { stress: values.map((row) => [...row]), disp, deck: written.text };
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

  it('a bar sheared in the xy plane gives the measured G13 for build axis x and the derived G12 = E_xy / (2 (1 + nu12)) for build axis z (ux = gamma y on every node)', () => {
    const sheared = (layerAxis: readonly number[]): number[][] => {
      const bar = barDocument({ supports: false });
      const printed = execute(withMeasuredCoupons(bar.doc), 'set_print_idealization', {
        analysisId: bar.analysisId,
        entityId: bar.boxId,
        ...BAR_PRINT,
        layerAxis,
        measured: MEASURED,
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
    const inPlane = sheared([0, 0, 1]);
    const through = sheared([1, 0, 0]);
    const g12 = (2000 * factor) / (2 * 1.35);
    expect(inPlane).toHaveLength(8);
    expect(through).toHaveLength(8);
    for (const row of inPlane) expect(Math.abs((row[3] ?? 0) / (g12 * 0.002) - 1)).toBeLessThan(1e-5);
    for (const row of through) expect(Math.abs((row[3] ?? 0) / (400 * 0.002) - 1)).toBeLessThan(1e-5);
    for (const row of [...inPlane, ...through]) for (const normal of row.slice(0, 3)) expect(Math.abs(normal)).toBeLessThan(1e-3);
  });

  it('a flat-printed bar pulled in the plane contracts by nu12 across the layers and nu13 along the build direction (eps_3 = -nu13 sigma_1 / E_1)', () => {
    const solved = pull([0, 0, 1], withMeasuredCoupons, { measured: MEASURED });
    const strain = 0.001;
    const sigma1 = 2000 * factor * strain;
    for (const row of solved.stress) expect(Math.abs((row[0] ?? 0) / sigma1 - 1)).toBeLessThan(1e-5);
    // nodes 1 (origin), 3 (y = 1), 5 (z = 1): the field is linear, so the displacement of a unit-distance node is the strain
    const ey = (solved.disp['3']?.[1] ?? NaN) / 1;
    const ez = (solved.disp['5']?.[2] ?? NaN) / 1;
    expect(Math.abs(ey / (-0.35 * strain) - 1)).toBeLessThan(1e-4);
    expect(Math.abs(ez / (-0.25 * strain) - 1)).toBeLessThan(1e-4);
    expect(Math.abs(ez / -((0.25 * sigma1) / (2000 * factor)) - 1)).toBeLessThan(1e-4);
  });
});
