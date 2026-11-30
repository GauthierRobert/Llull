import { describe, expect, it } from 'vitest';
import { axisSeries, checkLabel, parseFlightReport, parseFlightRun, sampleIndexAt, verdictTone } from '@ui/panels/flight/flightData';
import { markerRadius } from '@ui/viewport/3d/flight/flightPath';

describe('flight panel data', () => {
  it('rejects shapes that are not a run or a report (a refusal has no data)', () => {
    expect(parseFlightRun(undefined)).toBeNull();
    expect(parseFlightRun({ verdict: 'PASS' })).toBeNull();
    expect(parseFlightReport({ verdict: 'GREAT', checks: [] })).toBeNull();
    expect(parseFlightReport(null)).toBeNull();
  });

  it('reads a summary run without series or poses as empty arrays and an open loop without control numbers', () => {
    const run = parseFlightRun({ scenarioId: 's', control: null, vehicle: { bodyId: 'b', massKg: 2 } });
    expect(run).toMatchObject({ scenarioId: 's', massKg: 2, saturationFraction: null, thrustToWeight: null, path: [], times: [] });
  });

  it('keeps points index-aligned with the times: a malformed point holds the last valid one, a length mismatch drops the path', () => {
    const run = parseFlightRun({
      scenarioId: 's',
      vehicle: { bodyId: 'b' },
      series: {
        times: [0, 1, 2, 3],
        positionM: [
          [1, 2, 3],
          [1, 2],
          [null, 0, 0],
          [4, 5, 6],
        ],
      },
      poses: {
        bodies: {
          b: {
            position: [
              [0, 0, 1],
              [0, 1],
            ],
          },
        },
      },
    });
    expect(run?.positionM).toEqual([
      [1, 2, 3],
      [1, 2, 3],
      [1, 2, 3],
      [4, 5, 6],
    ]);
    expect(run?.path).toEqual([]);
    const leading = parseFlightRun({
      scenarioId: 's',
      series: {
        times: [0, 1],
        positionM: [
          [null, 0, 0],
          [7, 8, 9],
        ],
      },
    });
    expect(leading?.positionM).toEqual([
      [7, 8, 9],
      [7, 8, 9],
    ]);
    expect(parseFlightRun({ scenarioId: 's', series: { times: [0], positionM: [['x']] } })?.positionM).toEqual([]);
  });

  it('drops malformed checks and tones the verdicts', () => {
    const report = parseFlightReport({ verdict: 'FAIL', checks: [{ name: 'a', status: 'FAIL', value: 1 }, { name: 3 }] });
    expect(report?.checks.map((check) => check.name)).toEqual(['a']);
    expect(verdictTone('FAIL')).toBe('bad');
    expect(verdictTone('MARGINAL')).toBe('warn');
  });

  it('finds the replay sample, splits axes and words the check ids', () => {
    expect(sampleIndexAt([0, 0.5, 1], 0.7)).toBe(1);
    expect(sampleIndexAt([0, 0.5, 1], 9)).toBe(2);
    expect(sampleIndexAt([], 1)).toBe(0);
    expect(
      axisSeries([
        [1, 2, 3],
        [4, 5, 6],
      ]),
    ).toEqual([
      [1, 4],
      [2, 5],
      [3, 6],
    ]);
    expect(checkLabel('final_position_error_m')).toBe('final position error');
  });

  it('sizes the marker from the path extent with a floor', () => {
    expect(markerRadius([], 0.5)).toBe(0.5);
    expect(
      markerRadius(
        [
          [0, 0, 0],
          [0, 0, 1000],
        ],
        0.5,
      ),
    ).toBe(25);
    expect(
      markerRadius(
        [
          [0, 0, 0],
          [0, 0, 1],
        ],
        0.5,
      ),
    ).toBe(0.5);
  });
});
