/**
 * A spec-break run is an obstacle with the outside diameter of ITS spec: DN125 is NPS 5 = 141.3 mm in the ASME line spec and 139.7 mm in an EN 10220 spec (hand values of
 * ASME B36.10M and EN 10220), so the clearance box (micrometres in the obstacle, read back in mm) of the break run is 1.6 mm narrower than the box of the same run on the line spec.
 */

import { describe, expect, it } from 'vitest';
import { collectObstacles } from '@aec/plant/piping/autoRoute/obstacles';
import { apply, ok } from '../../../helpers/commandAssertions';
import { cs150Line } from './rteFixtures';

const EN_SPEC = {
  format: 'llull-pipe-spec',
  schemaVersion: 1,
  id: 'ENX',
  dimensionalStandard: 'EN',
  rating: { system: 'EN 1092-1', pn: 16 },
  corrosionAllowance: { value: 1, unit: 'mm' },
  sizeRange: { fromDn: 100, toDn: 150 },
  catalogs: ['llull-open-piping'],
  components: [{ id: 'P', type: 'pipe', fromDn: 100, toDn: 150, standard: 'EN 10220', wallMm: 4, catalogRef: 'en-10220' }],
  status: 'draft',
};

describe('auto-route obstacles of a spec-break run', () => {
  it('use the outside diameter of the run spec, not of the line spec', () => {
    const { doc, lineId } = cs150Line(125, '8001');
    const routed = ok(doc, 'route_pipe', {
      lineId,
      from: { point: [0, 0, 0], direction: [1, 0, 0] },
      legs: [{ direction: '+X', length: 3000 }],
    });
    const runId = routed.affected.find((id) => id.startsWith('run-')) as string;
    const withEn = apply(routed.document, 'import_pipe_spec', { spec: EN_SPEC });
    const broken = apply(withEn, 'set_run_spec', { runId, spec: 'ENX' });
    // A derived run is an obstacle through its derived bodies; the leg box of the spec reads the spec of the RUN for a run that does not derive (its start names a run that does not exist, so it has no bodies).
    const unbuilt = (d: typeof doc): typeof doc => {
      const piping = d.plant?.piping as NonNullable<typeof d.plant>['piping'] & object;
      const run = piping.runs[runId] as (typeof piping.runs)[string];
      const entityIds = { ...piping.entityIds, [runId]: [] };
      return {
        ...d,
        plant: {
          ...d.plant,
          piping: {
            ...piping,
            entityIds,
            runs: {
              ...piping.runs,
              [runId]: { ...run, start: { ...run.start, ref: { kind: 'runEnd' as const, runId: 'run-none', end: 'end' as const } } },
            },
          },
        },
      };
    };
    const width = (document: typeof doc): number => {
      const d = unbuilt(document);
      const result = collectObstacles(d, d.plant?.piping as never, 0, {});
      if ('code' in result) throw new Error(result.message);
      const box = result.obstacles.find((entry) => entry.id === `${runId}#leg0`);
      if (box === undefined) throw new Error('no obstacle box for the run');
      return (box.max[1] - box.min[1]) / 1000;
    };
    expect(width(withEn)).toBeCloseTo(141.3, 1);
    expect(width(broken)).toBeCloseTo(139.7, 1);
  });
});
