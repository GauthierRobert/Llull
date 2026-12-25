/**
 * Audit C-08: section incidence, twist and camber must give the loading of the same wing at the same angle of attack, and the induced drag must
 * converge with refinement. Reference: Glauert's lifting-line series for the same planform (Anderson, "Fundamentals of Aerodynamics", §5.3.2),
 * solved here by collocation, independent of the lattice.
 */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument } from '@core/model/types';
import { data } from '../../../helpers/commandAssertions';

interface Row {
  readonly cl: number;
  readonly cdi: number;
  readonly cm: number;
}
interface Section {
  readonly leadingEdge: readonly [number, number, number];
  readonly chord: number;
  readonly incidenceDeg?: number;
}

/** AR 6 rectangular half wing: chord 1, semi-span 3. */
const wing = (rootDeg: number, tipDeg = rootDeg, dihedralDeg = 0): Section[] => [
  { leadingEdge: [0, 0, 0], chord: 1, incidenceDeg: rootDeg },
  { leadingEdge: [0, 3, 3 * Math.tan((dihedralDeg * Math.PI) / 180)], chord: 1, incidenceDeg: tipDeg },
];

function polar(sections: Section[], alphaDeg: number, spanwisePanels: number, extra: Record<string, unknown> = {}): Row {
  const { chordwisePanels = 4, ...surface } = extra;
  const result = data<{ polar: Row[] }>(createEmptyDocument(), 'analyze_vortex_lattice', {
    surfaces: [{ name: 'wing', sections, spanwisePanels, chordwisePanels, ...surface }],
    alphasDeg: [alphaDeg],
  });
  return result.polar[0]!;
}

/** Glauert series of the AR 6 rectangular wing (2π section slope) with geometric angle `angle(η)` in rad, η = 2y/b. */
function liftingLine(angle: (eta: number) => number, terms = 60): { cl: number; cdi: number } {
  const [aspect, mu] = [6, (2 * Math.PI) / (4 * 6)]; // μ = c a0 / (4 b)
  const rows = Array.from({ length: terms }, (_, i) => {
    const theta = ((i + 1) * Math.PI) / (2 * terms);
    const row = Array.from({ length: terms }, (_, k) => {
      const n = 2 * k + 1;
      return Math.sin(n * theta) * (Math.sin(theta) + n * mu);
    });
    return [...row, mu * angle(Math.cos(theta)) * Math.sin(theta)];
  });
  for (let c = 0; c < terms; c++) {
    const pivot = rows.slice(c).reduce((best, row) => (Math.abs(row[c]!) > Math.abs(best[c]!) ? row : best));
    rows.splice(rows.indexOf(pivot), 1);
    rows.splice(c, 0, pivot);
    for (const row of rows) {
      if (row === pivot) continue;
      const f = row[c]! / pivot[c]!;
      for (let k = c; k <= terms; k++) row[k]! -= f * pivot[k]!;
    }
  }
  const a = rows.map((row, i) => row[terms]! / row[i]!);
  return { cl: a[0]! * Math.PI * aspect, cdi: Math.PI * aspect * a.reduce((sum, value, k) => sum + (2 * k + 1) * value * value, 0) };
}

const DEG = Math.PI / 180;

describe('vortex lattice with incidence, twist, camber and dihedral', () => {
  it.each([12, 24, 48, 100])('AR 6 at 8 deg incidence, %i spanwise panels: the induced drag of the audit reference (0.0189)', (panels) => {
    const row = polar(wing(8), 0, panels, { chordwisePanels: panels > 48 ? 2 : 4 });
    expect(row.cdi).toBeGreaterThan(0.0189 * 0.97);
    expect(row.cdi).toBeLessThan(0.0189 * 1.03);
    const same = polar(wing(0), 8, panels, { chordwisePanels: panels > 48 ? 2 : 4 });
    expect(row.cl / same.cl).toBeCloseTo(1, 1.6);
  });

  it('lifting line and lattice agree within 5 % (a lifting surface at AR 6) on CDi / CL² of the untwisted wing', () => {
    const line = liftingLine(() => 8 * DEG);
    const row = polar(wing(8), 0, 48);
    expect(Math.abs(row.cdi / row.cl ** 2 / (line.cdi / line.cl ** 2) - 1)).toBeLessThan(0.05);
  });

  it('linear washout 8 -> 2 deg converges, at the lifting-line induced drag', () => {
    const line = liftingLine((eta) => (8 - 6 * Math.abs(eta)) * DEG);
    const rows = [12, 24, 48, 100].map((n) => polar(wing(8, 2), 0, n, { chordwisePanels: 2 }));
    for (let k = 1; k < rows.length; k++) expect(Math.abs(rows[k]!.cdi / rows[k - 1]!.cdi - 1)).toBeLessThan(0.02);
    const last = rows.at(-1)!;
    expect(Math.abs(last.cdi / last.cl ** 2 / (line.cdi / line.cl ** 2) - 1)).toBeLessThan(0.05);
  });

  it('a section with zero-lift angle -4 deg equals the flat plate at incidence = -zero-lift angle, at any refinement', () => {
    for (const panels of [12, 48]) {
      const cambered = polar(wing(0), 4, panels, { zeroLiftAngleDeg: -4 });
      const inclined = polar(wing(4), 4, panels);
      expect(cambered.cdi).toBeCloseTo(inclined.cdi, 12);
      expect(cambered.cdi / polar(wing(0), 8, panels).cdi).toBeCloseTo(1, 1.5);
    }
  });

  it('5 deg dihedral with incidence converges and stays close to the planar wing', () => {
    const rows = [12, 24, 48].map((n) => polar(wing(8, 8, 5), 0, n));
    for (let k = 1; k < rows.length; k++) expect(Math.abs(rows[k]!.cdi / rows[k - 1]!.cdi - 1)).toBeLessThan(0.02);
    expect(rows[2]!.cdi / polar(wing(8), 0, 48).cdi).toBeCloseTo(1, 1.3);
  });
});
