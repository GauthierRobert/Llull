/** relativeTo points of the piping route and placement commands (S3P-CRD-06): same result as the typed point, frame code first, unresolvable target refused. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { apply, expectRefusal } from '../../../helpers/commandAssertions';
import { cs150Document, pumpToVessel } from './rteFixtures';

const lineOf = (doc: CadDocument): string => doc.plant?.piping?.lineOrder.at(-1) as string;
const withLine = (doc: CadDocument): CadDocument =>
  apply(doc, 'create_pipeline', { service: 'P', sequence: '1001', spec: 'CS150', dn: 100 });

describe('relativeTo in piping commands', () => {
  const base = (): CadDocument => withLine(pumpToVessel());
  const anchor = { relativeTo: { object: 'P-101' }, offset: [0, 0, 2000] };
  const legsUp = [
    { direction: '+Z', length: 1000 },
    { direction: '+X', length: 3000 },
  ];

  it('route_pipe starts at an offset from equipment exactly where the typed point does', () => {
    const doc = base();
    const relative = apply(doc, 'route_pipe', { lineId: lineOf(doc), from: { point: anchor, direction: [0, 0, 1] }, legs: legsUp });
    const start = (relative.plant?.piping?.runOrder[0] &&
      relative.plant.piping.runs[relative.plant.piping.runOrder[0]]?.start.point) as unknown as number[];
    expect(start).toBeDefined();
    const typedStart = [start[0], start[1], start[2]];
    const typed = apply(doc, 'route_pipe', { lineId: lineOf(doc), from: { point: typedStart, direction: [0, 0, 1] }, legs: legsUp });
    expect(JSON.stringify(typed.plant?.piping?.runs)).toBe(JSON.stringify(relative.plant?.piping?.runs));
  });

  it('add_tie_in_point, route_problem and edit_route accept relative points', () => {
    const doc = base();
    const tie = apply(doc, 'add_tie_in_point', {
      tag: 'TI-1',
      position: { relativeTo: { object: 'V-101' }, offset: [0, 0, 100] },
      direction: [1, 0, 0],
      dn: 100,
      endType: 'BW',
    });
    expect(tie.plant?.piping?.tieInOrder).toHaveLength(1);
    const ends = (from: unknown, to: unknown): Record<string, unknown> => ({
      lineId: lineOf(doc),
      from: { point: from, direction: [0, 0, -1] },
      to: { point: to, direction: [0, 0, -1] },
    });
    const relativeEnds = ends(
      { relativeTo: { object: 'P-101' }, offset: [0, 300, 600] },
      { relativeTo: { object: 'P-101' }, offset: [3000, 300, 600] },
    );
    const typedEnds = ends([0, 0, 1000], [3000, 0, 1000]);
    const [relativeProblem, typedProblem] = [execute(doc, 'route_problem', relativeEnds), execute(doc, 'route_problem', typedEnds)];
    expect(relativeProblem.rejected).toBe(typedProblem.rejected);
    expect(relativeProblem.summary).toBe(typedProblem.summary);
    const routed = apply(doc, 'route_pipe', {
      lineId: lineOf(doc),
      from: { point: anchor, direction: [0, 0, 1] },
      legs: [
        { direction: '+Z', length: 1000 },
        { direction: '+X', length: 3000 },
        { direction: '+Y', length: 2000 },
      ],
    });
    const runId = routed.plant?.piping?.runOrder[0] as string;
    const moved = execute(routed, 'edit_route', {
      runId,
      op: 'insert_pi',
      index: 1,
      points: [{ relativeTo: { object: 'P-101' }, offset: [1500, 0, 3000] }],
    });
    expect(moved.rejected, moved.summary).toBeUndefined();
  });

  it('reports the frame code for an unknown frame and the relative code for an unknown target, without changing the document', () => {
    const doc = base();
    const params = { lineId: lineOf(doc), legs: [{ direction: '+Z', length: 1000 }] };
    expectRefusal(
      doc,
      'route_pipe',
      { ...params, from: { point: anchor, direction: [0, 0, 1] }, frame: 'NOFRAME' },
      'RTE_FRAME_UNSUPPORTED',
    );
    expectRefusal(
      doc,
      'route_pipe',
      { ...params, from: { point: { relativeTo: { object: 'NOPE' } }, direction: [0, 0, 1] } },
      'RTE_RELATIVE_INVALID',
    );
    expectRefusal(
      doc,
      'add_tie_in_point',
      { tag: 'T', position: { relativeTo: { object: 'NOPE' } }, direction: [1, 0, 0], dn: 100, endType: 'BW' },
      'RTE_RELATIVE_INVALID',
    );
    expect(cs150Document().plant?.piping?.runOrder ?? []).toEqual([]);
  });
});
