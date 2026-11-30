/**
 * PHY-09 validation pack, unit gate (`npm run quality:dyn`): the quick-check commands judged against
 * docs/physics/09-structural-dynamics/validation/expected_results.json by the PHY-00 judge (no solver). Measurements are
 * recorded when LLULL_PHYSICS_MEASUREMENTS names a file.
 */
import { describe, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { mustRun } from './fixtures';
import { expectCase } from '../../physics/benchmarkCases';

const PACK = '09-structural-dynamics';
type Data = Record<string, unknown>;
const data = (result: ReturnType<typeof execute>): Data => (result.data ?? {}) as Data;
const num = (value: unknown): number => Number(value);

describe('09 DYN validation cases through the registry', () => {
  const empty = createEmptyDocument();
  const harmonic = data(execute(empty, 'sdof_response', { fnHz: 100, zeta: 0.05, input: { kind: 'harmonic' } }));
  const peak = harmonic['peak'] as Data;
  const halfPower = harmonic['halfPower'] as Data;

  it('VC-DYN-01 dynamic amplification at fn equals Q', () => expectCase(PACK, 'VC-DYN-01', num(harmonic['amplificationAtFn'])));
  it('VC-DYN-02 receptance peak', () => expectCase(PACK, 'VC-DYN-02', [num(peak['fHz']) / 100, num(peak['amplification'])]));
  it('VC-DYN-03 half-power points and Q estimate', () =>
    expectCase(PACK, 'VC-DYN-03', [num(halfPower['f1Hz']) / 100, num(halfPower['f2Hz']) / 100, num(halfPower['qEstimate'])]));

  it('VC-DYN-05 Rayleigh coefficients from two damping ratios', () => {
    const result = data(execute(empty, 'damping_coefficients', { fromRatios: { f1Hz: 10, f2Hz: 100, zeta: 0.02 } }));
    const zetaAt = (result['zetaAt'] as Data[])[1] ?? {};
    expectCase(PACK, 'VC-DYN-05', [num(result['alpha']), num(result['beta']), num(zetaAt['zeta'])]);
  });

  it('VC-DYN-07 / 08 white-noise SDOF: Miles, exact, relative displacement', () => {
    const white = data(execute(empty, 'sdof_response', { fnHz: 100, Q: 10, input: { kind: 'random', asdG2PerHz: 0.04 } }));
    const banded = data(
      execute(empty, 'sdof_response', { fnHz: 100, zeta: 0.05, input: { kind: 'random', asdG2PerHz: 0.04 }, bandHz: [1e-4, 1e6] }),
    );
    expectCase(PACK, 'VC-DYN-07', [num(white['milesGrms']), num(white['exactGrms']), num(banded['exactGrms'])]);
    expectCase(PACK, 'VC-DYN-08', num(white['relativeDisplacementRmsMm']));
  });

  it('VC-DYN-10 / 11 GEVS component spectra', () => {
    let doc = mustRun(empty, 'define_vibration_spectrum', { name: 'q', library: 'gevs_component_qual' });
    doc = mustRun(doc, 'define_vibration_spectrum', { name: 'a', library: 'gevs_component_accept' });
    expectCase(PACK, 'VC-DYN-10', [
      num(data(execute(doc, 'psd_rms', { spectrum: 'q' }))['grms']),
      num(data(execute(doc, 'psd_rms', { spectrum: 'a' }))['grms']),
    ]);
    const sdof = data(execute(doc, 'sdof_response', { fnHz: 200, Q: 10, input: { kind: 'random', spectrum: 'q' } }));
    expectCase(PACK, 'VC-DYN-11', [num(sdof['milesGrms']), num(sdof['exactGrms'])]);
  });

  it('VC-DYN-13 half-sine shock response spectrum', () => {
    const frequenciesHz = [10, 20, 31.5, 50, 80, 100, 160, 250, 400, 630, 1000, 2000];
    const srs = data(
      execute(empty, 'shock_response_spectrum', { input: { kind: 'half_sine', peakG: 1, durationS: 0.011 }, Q: 10, frequenciesHz }),
    );
    expectCase(PACK, 'VC-DYN-13', (srs['maximax'] as number[]).map(num));
  });
});
