/** Review fixes of S3P-M6: membership is tested part by part (an L-shaped duct does not claim the inside corner of its extent), and a hazardous zone attached to its source checks that source. */

import { describe, expect, it } from 'vitest';
import { apply, data } from '../../../helpers/commandAssertions';
import { mainDoc } from '../hvac/fixtures';

const CORNER = { min: [2500, 2000, 2000], max: [3500, 3000, 3000] };

describe('space membership by parts', () => {
  const doc = apply(mainDoc({ diameterMm: 450 }), 'define_space', { name: 'KO-CORNER', kind: 'keep_out', box: CORNER });

  it('a keep-out in the inside corner of an L-shaped duct is not violated', () => {
    expect(data<{ counts: { byCode: Record<string, number> } }>(doc, 'check_spaces', {}).counts.byCode['SPC_KEEP_OUT_VIOLATED'] ?? 0).toBe(
      0,
    );
    expect(data<{ objects: unknown[] }>(doc, 'space_contents', { spaceId: 'KO-CORNER', rule: 'overlap' }).objects).toEqual([]);
  });

  it('a keep-out on the duct itself is violated; inside needs every part, centroid the weighted centre', () => {
    const hit = apply(doc, 'define_space', { name: 'KO-DUCT', kind: 'keep_out', box: { min: [3000, -500, 1000], max: [4000, 500, 2000] } });
    expect(data<{ counts: { byCode: Record<string, number> } }>(hit, 'check_spaces', {}).counts.byCode['SPC_KEEP_OUT_VIOLATED']).toBe(1);
    const all = apply(doc, 'define_space', { name: 'ALL', kind: 'zone', box: { min: [-1000, -1000, 0], max: [8000, 8000, 8000] } });
    expect(
      data<{ objects: Array<{ kind: string }> }>(all, 'space_contents', { spaceId: 'ALL', rule: 'inside', kinds: ['run'] }).objects,
    ).toHaveLength(1);
    const half = apply(doc, 'define_space', { name: 'HALF', kind: 'zone', box: { min: [-1000, -1000, 0], max: [8000, 3000, 8000] } });
    expect(data<{ objects: unknown[] }>(half, 'space_contents', { spaceId: 'HALF', rule: 'inside', kinds: ['run'] }).objects).toEqual([]);
    expect(data<{ objects: unknown[] }>(half, 'space_contents', { spaceId: 'HALF', rule: 'overlap', kinds: ['run'] }).objects).toHaveLength(
      1,
    );
  });

  it('a hazardous zone attached to its source reports the unrated source', () => {
    const zone = apply(mainDoc(), 'attach_space', {
      objectId: 'AHU-101',
      kind: 'hazardous',
      size: [5000, 3000, 3000],
      offset: [0, 0, 0],
      hazard: { zone: 1, gasGroup: 'IIB', tClass: 'T3' },
    });
    const findings = data<{ findings: Array<{ code: string; objectIds: string[] }> }>(zone, 'check_hazardous_areas', {}).findings;
    expect(findings.some((finding) => finding.code === 'SPC_HAZARD_RATING' && finding.objectIds.includes('equipment-1'))).toBe(true);
  });
});
