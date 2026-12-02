/** Fixtures of the penetration tests (SVC-M4): a 2 x 2 m slab (top z 2000, 200 thick) crossed by legacy pipes / trays / a duct, a wall and a steel member. */
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { apply, data } from '../../../helpers/commandAssertions';
import { pumpToVessel, SC01_LEGS } from '../../plant/piping/rteFixtures';

const SLAB_SQUARE = [
  [-1000, -1000],
  [1000, -1000],
  [1000, 1000],
  [-1000, 1000],
];

/** Empty mm document with a level and a slab (z 1800..2000). */
export function slabDocument(): CadDocument {
  const mm = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  return apply(mm, 'add_slab', { boundary: SLAB_SQUARE, thickness: 200, offset: 2000 });
}

/** The slab plus a vertical legacy pipe DN100 (OD 114.3) at the origin through it. */
export function pipeThroughSlab(extra: Record<string, unknown> = {}): { doc: CadDocument; pipeId: string; slabId: string } {
  const base = slabDocument();
  const doc = apply(base, 'add_pipe_run', {
    points: [
      [0, 0, 1000],
      [0, 0, 2500],
    ],
    dn: 100,
    ...extra,
  });
  const ids = Object.values(doc.building?.elements ?? {});
  return {
    doc,
    pipeId: (ids.find((element) => element.category === 'pipe')?.id ?? '') as string,
    slabId: (ids.find((element) => element.category === 'slab')?.id ?? '') as string,
  };
}

/** SC-RTE-01 scene routed with an insulated line (create_pipeline insulation) and the slab of the plan. */
export function insulatedLineThroughSlab(thickness: number): { doc: CadDocument; runId: string; slabId: string } {
  const base = pumpToVessel();
  const line = apply(base, 'create_pipeline', {
    service: 'P',
    sequence: '1001',
    spec: 'CS150',
    dn: 100,
    from: 'P-101:N2',
    to: 'V-101:N1',
    insulation: { code: 'H', thickness },
    designTempC: 60,
    designPressureBarG: 10,
  });
  const lineId = line.plant?.piping?.lineOrder.at(-1) as string;
  const params = { lineId, from: { portId: 'P-101:N2' }, to: { portId: 'V-101:N1' }, legs: SC01_LEGS };
  const runId = data<{ runId: string }>(line, 'route_pipe', params).runId;
  const routed = apply(apply(line, 'route_pipe', params), 'add_slab', { boundary: SLAB_SQUARE, thickness: 200, offset: 2000 });
  const slabId = Object.values(routed.building?.elements ?? {}).find((element) => element.category === 'slab')?.id ?? '';
  return { doc: routed, runId, slabId };
}
