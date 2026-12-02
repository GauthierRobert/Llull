/** LandXML 1.2 export: each Spiral / Curve carries its OWN PI (review-eng-aec P1-2), not the PI of the whole spiral-arc-spiral curve. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { metricDocument } from './fixtures';

type Pt = [number, number];

/** R 200 m, spirals 60 m, a 60° deflection at PI (500, 0). */
function exported(spiral: number): string {
  const turn = Math.PI / 3;
  const points = [
    [0, 0],
    [500, 0],
    [500 + 500 * Math.cos(turn), 500 * Math.sin(turn)],
  ];
  const added = execute(metricDocument(), 'add_alignment', { points, radii: [200], spirals: [spiral] });
  expect(added.affected.length, added.summary).toBeGreaterThan(0);
  return (execute(added.document, 'export_landxml', { date: '2026-12-02' }).data as { text: string }).text;
}

/** LandXML "northing easting" -> [x, y]. */
const point = (element: string, tag: string): Pt => {
  const match = new RegExp(`<${tag}>([^<]+)</${tag}>`).exec(element);
  const [north, east] = (match?.[1] ?? '').split(' ').map(Number) as [number, number];
  return [east, north];
};
const attribute = (element: string, name: string): number => Number(new RegExp(`${name}="([^"]+)"`).exec(element)?.[1]);
const distance = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

describe('LandXML spiral and inner-arc PI', () => {
  it('writes each spiral PI tanLong from its tangent end, on the tangent line (R 200, Ls 60, Δ 60°)', () => {
    const text = exported(60);
    const [entry, exit] = text.match(/<Spiral [^]*?<\/Spiral>/g) ?? [];
    const entryPi = point(entry!, 'PI');
    const entryTs = point(entry!, 'Start');
    expect(distance(entryPi, entryTs)).toBeCloseTo(attribute(entry!, 'tanLong'), 3);
    expect(distance(entryPi, entryTs)).toBeCloseTo(40.05, 2);
    expect(entryPi[1]).toBeCloseTo(0, 4);
    const exitPi = point(exit!, 'PI');
    const exitSt = point(exit!, 'End');
    expect(distance(exitPi, exitSt)).toBeCloseTo(attribute(exit!, 'tanLong'), 3);
    expect(distance(exitPi, point(exit!, 'Start'))).toBeCloseTo(attribute(exit!, 'tanShort'), 3);
    expect(distance(entryPi, point(entry!, 'End'))).toBeCloseTo(attribute(entry!, 'tanShort'), 3);
    expect(distance(entryPi, [500, 0])).toBeGreaterThan(100);
  });

  it('writes the inner arc PI at R tan(arc / 2) from its PC and PT', () => {
    const curve = (exported(60).match(/<Curve [^]*?<\/Curve>/g) ?? [])[0]!;
    const arcAngle = (attribute(curve, 'delta') * Math.PI) / 180;
    const pi = point(curve, 'PI');
    const tangent = 200 * Math.tan(arcAngle / 2);
    expect(tangent).toBeCloseTo(78.4, 1);
    expect(distance(pi, point(curve, 'Start'))).toBeCloseTo(tangent, 3);
    expect(distance(pi, point(curve, 'End'))).toBeCloseTo(tangent, 3);
  });

  it('keeps the alignment PI for a simple arc without spirals', () => {
    const curve = (exported(0).match(/<Curve [^]*?<\/Curve>/g) ?? [])[0]!;
    const pi = point(curve, 'PI');
    expect(pi[0]).toBeCloseTo(500, 4);
    expect(pi[1]).toBeCloseTo(0, 4);
    expect(exported(0)).not.toContain('<Spiral');
  });
});
