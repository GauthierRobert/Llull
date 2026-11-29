/**
 * Same-kernel STEP self-check (TR-XCH-06) with repeated product names: a plant holds many parts of one name (eight "Anchor bolt M30" per base
 * plate), and export_step_ap242 must compare each with a validation group of its own instead of reporting them missing.
 */

import { describe, expect, it } from 'vitest';
import { type ExpectedGvp, type FileGvpGroup, selfCheckGvp } from '@core/commands/exchange/fileGvp';

const body = (product: string, volume: number, area: number): FileGvpGroup => ({
  product,
  volume,
  area,
  target: 'part',
  placeholder: false,
  definition: 'SHAPE_ASPECT',
});
const want = (name: string, volume: number, area: number): ExpectedGvp => ({ name, volume, area, assembly: false });

describe('selfCheckGvp with repeated product names', () => {
  it('pairs two same-named products with their own groups by nearest volume (green)', () => {
    const check = selfCheckGvp(
      [want('Feed', 1000, 600), want('Feed', 2000, 1000)],
      [body('Feed', 2000, 1000), body('Feed', 1000, 600)],
      () => 30,
    );
    expect(check.missing).toEqual([]);
    expect(check.band).toBe('green');
    expect(check.products).toBe(2);
  });

  it('pairs identical same-named parts (equal volume) by their centre point', () => {
    const bolt = (x: number): FileGvpGroup => ({ ...body('Anchor bolt M30', 700, 500), centroid: [x, 0, 0] });
    const at = (x: number): ExpectedGvp => ({ ...want('Anchor bolt M30', 700, 500), centroid: [x, 0, 0] });
    const check = selfCheckGvp([at(0), at(250), at(500)], [bolt(500), bolt(0), bolt(250)], () => 600);
    expect(check.missing).toEqual([]);
    expect(check.band).toBe('green');
  });

  it('still turns red when the file holds fewer same-named groups than products', () => {
    const check = selfCheckGvp([want('Feed', 1000, 600), want('Feed', 2000, 1000)], [body('Feed', 1000, 600)], () => 30);
    expect(check.missing).toEqual(['Feed']);
    expect(check.band).toBe('red');
  });

  it('turns red when a same-named group disagrees with the model', () => {
    const check = selfCheckGvp(
      [want('Feed', 1000, 600), want('Feed', 2000, 1000)],
      [body('Feed', 1000, 600), body('Feed', 2100, 1000)],
      () => 30,
    );
    expect(check.missing).toEqual([]);
    expect(check.band).toBe('red');
  });
});
