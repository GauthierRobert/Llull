/** Plot strip geometry and drive-readout id resolution of render_animation (PHY-22 MOV-M5, TR-MOV-18 / 19), without a simulation. */
import { describe, expect, it } from 'vitest';
import { driveRefOf, resolveDriveRef } from '@core/commands/render/animation/driveReadouts';
import { plotStripOf } from '@core/commands/render/animation/plotStrip';
import { plotStripPixels } from '@core/commands/render/animation/plotStripPixels';
import { rasterScenePixels } from '@core/commands/render/raster';

const motors = { m1: {} };
const ramp = Array.from({ length: 11 }, (_, k) => k / 10);

describe('plotStripOf', () => {
  const series = [
    {
      id: 'm1.torque',
      unit: 'N·m',
      times: ramp,
      values: ramp,
      limits: [
        { label: 'continuous', value: 2 },
        { label: 'peak', value: 4 },
      ],
    },
  ];

  it('places the cursor at left + t / duration × (right − left), clamped to the axis', () => {
    const strip = plotStripOf({ width: 400, heightPx: 120, font: null, series, durationS: 2 });
    expect(strip.cursorX(0)).toBe(strip.left);
    expect(strip.cursorX(1)).toBeCloseTo((strip.left + strip.right) / 2, 12);
    expect(strip.cursorX(5)).toBe(strip.right);
    expect(strip.cursorX(-1)).toBe(strip.left);
    expect(strip.bands[0]).toMatchObject({ min: 0, max: 4 });
  });

  it('draws the cursor as the nearest stroke and a zero duration collapses it to the left edge', () => {
    const strip = plotStripOf({ width: 400, heightPx: 120, font: null, series, durationS: 0 });
    expect(strip.cursorX(3)).toBe(strip.left);
    const primitives = strip.at(0);
    expect(primitives.strokes[primitives.strokes.length - 1]?.color).toEqual([255, 255, 255]);
  });

  it('thins a long series and rasterises an opaque strip of the asked size', () => {
    const long = Array.from({ length: 5000 }, (_, k) => k);
    const strip = plotStripOf({
      width: 100,
      heightPx: 60,
      font: null,
      series: [{ id: 'a', unit: 'u', times: long, values: long.map((v) => v % 7), limits: [] }],
      durationS: 5000,
    });
    const curve = strip.at(10).strokes.find((stroke) => stroke.halfWidth === 1.1);
    expect(curve?.points.length).toBeLessThanOrEqual(4 * (strip.right - strip.left + 1));
    const ys = curve?.points.map((p) => p[1]) ?? [];
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0);
    const pixels = plotStripPixels(strip.at(10), 100, 60, [0, 0, 0], rasterScenePixels);
    expect(pixels).toHaveLength(100 * 60 * 4);
    expect(pixels.filter((_, i) => i % 4 === 3).every((alpha) => alpha === 255)).toBe(true);
  });

  it('keeps a one-sample spike inside a pixel column', () => {
    const times = Array.from({ length: 2000 }, (_, k) => k);
    const values = times.map((k) => (k === 777 ? 100 : 0));
    const strip = plotStripOf({
      width: 100,
      heightPx: 60,
      font: null,
      series: [{ id: 's', unit: 'u', times, values, limits: [] }],
      durationS: 2000,
    });
    const curve = strip.at(0).strokes.find((stroke) => stroke.halfWidth === 1.1);
    const ys = curve?.points.map((p) => p[1]) ?? [];
    expect(Math.min(...ys)).toBeLessThan(Math.max(...ys) - 5);
  });

  it('gives a flat series a band, and an empty set of series an empty strip', () => {
    const flat = plotStripOf({
      width: 200,
      heightPx: 80,
      font: null,
      series: [{ id: 'f', unit: 'u', times: [0, 1], values: [3, 3], limits: [] }],
      durationS: 1,
    });
    expect(flat.bands[0]).toMatchObject({ min: 3, max: 3 });
    const none = plotStripOf({
      width: 200,
      heightPx: 80,
      font: null,
      series: [{ id: 'e', unit: 'u', times: [], values: [], limits: [] }],
      durationS: 1,
    });
    expect(none.bands[0]).toMatchObject({ min: 0, max: 1 });
  });
});

describe('driveRefOf and resolveDriveRef', () => {
  it('recognises motor quantities and ledger keys by shape, never inherited names', () => {
    expect(driveRefOf('m1.current', motors)).toEqual({ kind: 'drive', motor: 'm1', quantity: 'current' });
    expect(driveRefOf('ledger.copper', motors)).toEqual({ kind: 'ledger', key: 'copper' });
    for (const id of ['m1.flux', 'm2.current', 'current', '.current', 'toString.current', '__proto__.speed', 'constructor.speed'])
      expect(driveRefOf(id, motors)).toBeNull();
    expect(driveRefOf('m1.toString', motors)).toBeNull();
  });

  it('names the missing series, and sums the cumulative entries of a kind', () => {
    const run = {
      drives: { m1: { series: { currentA: [1, 2, 3] }, limits: { windingMaxC: 150 } } },
      ledger: {
        entries: [
          { element: 'm1', kind: 'copper', cumulativeJ: [0, 1, 2] },
          { element: 'm2', kind: 'copper', cumulativeJ: [0, 2, 4] },
          { element: 'joints', kind: 'friction', cumulativeJ: [0, 1] },
          { element: 'mechanism', kind: 'kinetic' },
        ],
      },
    };
    expect(resolveDriveRef({ kind: 'drive', motor: 'm1', quantity: 'current' }, 'm1.current', run, 3)).toMatchObject({
      values: [1, 2, 3],
      unit: 'A',
      limits: [],
    });
    expect(resolveDriveRef({ kind: 'drive', motor: 'm1', quantity: 'speed' }, 'm1.speed', run, 3)).toContain('no speed series');
    expect(resolveDriveRef({ kind: 'drive', motor: 'm1', quantity: 'windingTemperature' }, 'm1.windingTemperature', run, 3)).toContain(
      'thermal data',
    );
    expect(resolveDriveRef({ kind: 'drive', motor: 'm1', quantity: 'current' }, 'm1.current', run, 5)).toContain('no current series');
    expect(resolveDriveRef({ kind: 'ledger', key: 'copper' }, 'ledger.copper', run, 3)).toMatchObject({ values: [0, 3, 6], unit: 'J' });
    expect(resolveDriveRef({ kind: 'ledger', key: 'm2/copper' }, 'ledger.m2/copper', run, 3)).toMatchObject({ values: [0, 2, 4] });
    expect(resolveDriveRef({ kind: 'ledger', key: 'friction' }, 'ledger.friction', run, 3)).toContain('no cumulative series');
    expect(resolveDriveRef({ kind: 'ledger', key: 'kinetic' }, 'ledger.kinetic', run, 3)).toContain('no cumulative series');
    expect(resolveDriveRef({ kind: 'ledger', key: 'copper' }, 'ledger.copper', {}, 3)).toContain('no cumulative series');
  });

  it('adds the limit lines of the quantity: continuous and peak torque, the winding maximum', () => {
    const run = {
      drives: {
        m1: { series: { jointTorqueNm: [0], windingC: [25] }, limits: { continuousTorqueNm: 1, peakTorqueNm: 3, windingMaxC: 150 } },
      },
    };
    expect(resolveDriveRef({ kind: 'drive', motor: 'm1', quantity: 'torque' }, 'm1.torque', run, 1)).toMatchObject({
      limits: [
        { label: 'continuous', value: 1 },
        { label: 'peak', value: 3 },
      ],
    });
    expect(resolveDriveRef({ kind: 'drive', motor: 'm1', quantity: 'windingTemperature' }, 'm1.windingTemperature', run, 1)).toMatchObject({
      limits: [{ label: 'max', value: 150 }],
    });
  });
});
