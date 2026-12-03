/**
 * Nastran BDF of B31 beams (05 §13.x): CBAR + PBAR cards read back with an independent fixed-field parser (no Nastran solver on this machine: the deck is NOT solved, and
 * no Nastran-format reader exists in the repo besides the optional pyNastran check in bdfWriter.test.ts), the loads / supports as the INP writer splits them, and the refusals.
 */

import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/model/types';
import { pbarOf } from '@cae/decks/bdf/beam';
import { writeBdf } from '@cae/decks/bdfWriter';
import { barDocument, beamMeshOf, must, supportsAndLoad } from './beamFixtures';

type Card = { readonly name: string; readonly fields: string[] };

/** Bulk cards of a small-field deck: 8-character fields, a continuation line (blank name) extends the card at its 9th field. */
function bulkOf(text: string): Card[] {
  const lines = text.split('\n');
  const cards: Card[] = [];
  for (const line of lines.slice(lines.indexOf('BEGIN BULK') + 1)) {
    if (line.startsWith('$') || line === 'ENDDATA' || line.trim() === '' || line.startsWith('PARAM')) continue;
    const fields = Array.from({ length: 8 }, (_, index) => line.slice(8 + index * 8, 16 + index * 8).trim());
    if (line.slice(0, 8).trim() === '') cards.at(-1)?.fields.push(...fields);
    else cards.push({ name: line.slice(0, 8).trim(), fields });
  }
  return cards;
}

/** A Nastran real (`7.85E-9`, `1.2346-4`, `.5`) as a number. */
const realOf = (field: string | undefined): number => Number((field ?? '').replace(/^([+-]?[\d.]+)([+-]\d+)$/, '$1E$2'));

/** Torsion constant of a w x t rectangle (w >= t) from the series with 200 odd terms: the reference the writer's 7 terms are compared to. */
function rectangleTorsion(w: number, t: number): number {
  let sum = 0;
  for (let n = 1; n < 400; n += 2) sum += Math.tanh((n * Math.PI * w) / (2 * t)) / n ** 5;
  return (w * t ** 3) / 3 - (64 * t ** 4 * sum) / Math.PI ** 5;
}

const beamBar = (options: Record<string, unknown>, order: 1 | 2 = 1): { doc: CadDocument; analysisId: string; barId: string } => {
  const bar = barDocument(options);
  const doc = must(supportsAndLoad(bar.doc, bar.analysisId, bar.barId), 'set_mesh_controls', {
    analysisId: bar.analysisId,
    globalSize: 50,
    order,
  });
  return { doc, analysisId: bar.analysisId, barId: bar.barId };
};

const bdfOf = (doc: CadDocument, analysisId: string): string => {
  const result = writeBdf(doc, analysisId, beamMeshOf(doc, analysisId).mesh);
  if ('code' in result) throw new Error(`${result.code}: ${result.message}`);
  return result.text;
};

describe('BDF of B31 beams', () => {
  it('writes one CBAR per element (orientation = the section 1-axis) and a PBAR whose A, I1, I2 round-trip to the section 20 x 10 (width along the 1-axis, z)', () => {
    const { doc, analysisId } = beamBar({});
    const cards = bulkOf(bdfOf(doc, analysisId));
    const bars = cards.filter((card) => card.name === 'CBAR');
    expect(bars.map((card) => card.fields.slice(0, 7))).toEqual([
      ['1', '1', '1', '2', '0.', '0.', '1.'],
      ['2', '1', '2', '3', '0.', '0.', '1.'],
    ]);
    expect(cards.filter((card) => card.name === 'GRID')).toHaveLength(3);
    expect(cards.some((card) => card.name === 'PSOLID')).toBe(false);
    const pbar = cards.find((card) => card.name === 'PBAR');
    const [pid, mid, area, i1, i2, torsion] = pbar?.fields ?? [];
    expect([pid, mid]).toEqual(['1', '1']);
    expect(realOf(area)).toBeCloseTo(200, 9);
    expect(realOf(i1)).toBeCloseTo((10 * 20 ** 3) / 12, 2);
    expect(realOf(i2)).toBeCloseTo((20 * 10 ** 3) / 12, 2);
    expect(Math.abs(realOf(torsion) / rectangleTorsion(20, 10) - 1)).toBeLessThan(1e-5);
    expect((pbar?.fields.slice(8, 16) ?? []).map(realOf)).toEqual([10, 5, 10, -5, -10, -5, -10, 5]);
    expect((pbar?.fields.slice(16, 18) ?? []).map((field) => Number(realOf(field).toFixed(6)))).toEqual([0.833333, 0.833333]);
    expect(cards.find((card) => card.name === 'MAT1')?.fields.slice(0, 5)).toEqual(['1', '210000.', '', '.3', '7.85E-9']);
  });

  it('writes the supports, the loads and the output request as for a solid: fixed = 123456, nodal forces, line load x tributary length, moment applied on the node', () => {
    const { doc, analysisId, barId } = beamBar({});
    let next = must(doc, 'add_fea_load', {
      analysisId,
      name: 'm',
      kind: 'moment',
      vector: [0, 0, 500],
      target: { entityId: barId, facesNear: [[100, 5, 10]] },
    });
    next = must(next, 'add_fea_load', {
      analysisId,
      name: 'w',
      kind: 'force',
      distribution: 'per_length',
      vector: [0, 0, -1],
      target: { entityId: barId, pointsNear: [[0, 5, 10]] },
    });
    const text = bdfOf(next, analysisId);
    expect(text).toContain('FORCE(SORT1,REAL) = ALL');
    const cards = bulkOf(text);
    expect(cards.find((card) => card.name === 'SPC1')?.fields.slice(0, 3)).toEqual(['1', '123456', '1']);
    expect(cards.filter((card) => card.name === 'RBE3')).toEqual([]);
    expect(cards.find((card) => card.name === 'MOMENT')?.fields.slice(0, 7)).toEqual(['100', '3', '', '500.', '0.', '0.', '1.']);
    const forces = cards.filter((card) => card.name === 'FORCE').map((card) => card.fields.slice(0, 7));
    // B31 tributary lengths of two 50 mm elements: 25, 50, 25; the tip carries the 100 N tip load besides
    expect(forces.slice(0, 2)).toEqual([
      ['100', '1', '', '25.', '0.', '0.', '-1.'],
      ['100', '2', '', '50.', '0.', '0.', '-1.'],
    ]);
    const tip = forces[2] ?? [];
    expect(realOf(tip[3]) * realOf(tip[5])).toBeCloseTo(-100, 3);
    expect(realOf(tip[3]) * realOf(tip[6])).toBeCloseTo(-25, 3);
  });

  it('a modal beam case writes CBAR / PBAR with SOL 103', () => {
    const bar = barDocument({}, 'modal');
    const fixed = must(bar.doc, 'add_fea_constraint', {
      analysisId: bar.analysisId,
      name: 'fix',
      kind: 'fixed',
      target: { entityId: bar.barId, facesNear: [[0, 5, 10]] },
    });
    const doc = must(fixed, 'set_mesh_controls', { analysisId: bar.analysisId, globalSize: 50, order: 1 });
    const text = bdfOf(doc, bar.analysisId);
    expect(text).toContain('SOL 103');
    expect(bulkOf(text).filter((card) => card.name === 'CBAR')).toHaveLength(2);
  });

  it('refuses B32 beams by name (order 2, and every circ / pipe section) and a remote force on a beam', () => {
    const quadratic = beamBar({}, 2);
    const refused = writeBdf(quadratic.doc, quadratic.analysisId, beamMeshOf(quadratic.doc, quadratic.analysisId).mesh);
    expect(refused).toMatchObject({ code: 'FEA_BDF_UNSUPPORTED' });
    expect('message' in refused ? refused.message : '').toContain('CBAR / PBAR');
    const round = beamBar({ beamSection: { kind: 'circ', diameter: 8 } });
    const circ = writeBdf(round.doc, round.analysisId, beamMeshOf(round.doc, round.analysisId).mesh);
    expect('message' in circ ? circ.message : '').toContain('B32');
    const base = beamBar({});
    const remote = must(base.doc, 'add_fea_load', {
      analysisId: base.analysisId,
      name: 'r',
      kind: 'force',
      vector: [0, 0, 1],
      referencePoint: [100, 5, 20],
      target: { entityId: base.barId, facesNear: [[100, 5, 10]] },
    });
    expect(writeBdf(remote, base.analysisId, beamMeshOf(remote, base.analysisId).mesh)).toMatchObject({ code: 'FEA_LOAD_INVALID' });
  });
});

describe('PBAR section constants', () => {
  it('match the closed forms: a square J = 0.1406 a^4, a thin strip J -> w t^3 / 3, I1 about the 1-axis width', () => {
    const square = pbarOf({ kind: 'rect', width: 10, height: 10 });
    expect(Math.abs(square.torsion / rectangleTorsion(10, 10) - 1)).toBeLessThan(1e-6);
    expect(square.torsion / 10 ** 4).toBeCloseTo(0.14058, 4);
    expect(square.i1).toBeCloseTo(square.i2, 9);
    const strip = pbarOf({ kind: 'rect', width: 100, height: 1 });
    expect(strip.torsion).toBeCloseTo(100 / 3, 0);
    expect(strip.i1).toBeCloseTo((1 * 100 ** 3) / 12, 6);
    expect(strip.i2).toBeCloseTo((100 * 1) / 12, 6);
  });
});
