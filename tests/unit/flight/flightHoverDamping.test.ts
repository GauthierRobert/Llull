/**
 * Audit C-16: hover damping of a rotor whose table starts at J = 0. T = C_T(J) ρ n² D⁴ with J = V / (n D) gives ∂T/∂V = C_T'(0) ρ n D³ per rotor, so the
 * heave root is 4 C_T' ρ n D³ / m; a rate p about x moves a rotor at arm y by V = p y, so the roll root is 4 y² C_T' ρ n D³ / I_xx.
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { expectPure } from '../../helpers/expectNoOp';
import { G, airframe, rotorParams, step } from './flightFixture';

const [RHO, D, MASS, ARM, IXX] = [1.225, 0.254, 1.115, 0.18, 0.012];
const [CT0, SLOPE] = [0.1158, -0.09];

/** The quad X of the fixtures with a linear C_T(J) table from `firstJ` to 0.6. */
function hover(firstJ: number): CadDocument {
  let doc = airframe(MASS, [IXX, IXX, 0.022], [0, 0, -G]);
  const points = [...new Set([firstJ, 0, 0.3, 0.6])].map((j) => [j, CT0 + SLOPE * j, 0.0466]);
  const { thrustCoefficient: _ct, powerCoefficient: _cp, source: _source, ...common } = rotorParams({ rpm: 0, spinInertiaKgM2: 2e-5 });
  for (const [id, x, y, spin] of [
    ['r1', 180, -180, 'ccw'],
    ['r2', -180, 180, 'ccw'],
    ['r3', 180, 180, 'cw'],
    ['r4', -180, -180, 'cw'],
  ])
    doc = step(doc, 'add_rotor', { ...common, id, hub: [x, y, 0], spin, table: { points, source: 'test table' } }).doc;
  doc = step(doc, 'add_flight_controller', { body: 'frame', maxRpm: 8000, id: 'fc' }).doc;
  return step(doc, 'define_flight_scenario', { body: 'frame', controller: 'fc', id: 's', durationS: 1 }).doc;
}
interface Linear {
  a: number[][];
  warnings: string[];
  modes: { label: string; stability: string }[];
}
const linear = (doc: CadDocument): Linear => execute(doc, 'linearize_flight', { scenario: 's' }).data as Linear;

describe('linearize_flight at hover: rotor damping', () => {
  const n = Math.sqrt((MASS * G) / (4 * CT0 * RHO * D ** 4));
  const perRotor = SLOPE * RHO * n * D ** 3;

  it.each([0, -0.3])('heave and roll damping equal the closed form with a table from J = %d', (firstJ) => {
    const { a } = linear(hover(firstJ));
    expect((a[2]?.[2] ?? 0) / ((4 * perRotor) / MASS)).toBeCloseTo(1, 6);
    expect((a[3]?.[3] ?? 0) / ((4 * ARM ** 2 * perRotor) / IXX)).toBeCloseTo(1, 6);
  });

  it('says that the table ends at the trim point, and only then', () => {
    expect(linear(hover(0)).warnings.join(' ')).toMatch(/r1, r2, r3, r4 work at the first advance ratio/);
    expect(linear(hover(-0.3)).warnings.join(' ')).not.toContain('advance ratio of their');
    const doc = hover(0);
    expectPure(doc, () => execute(doc, 'linearize_flight', { scenario: 's' }));
  });
});
