/** S3P-PIP-18: a routed run follows its equipment nozzle: update_nozzle stretches the last leg to the moved nozzle, and a move beyond what the run absorbs breaks it (RTE_STRETCH_FAILED), never leaves it open. */

import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/model/types';
import type { PipeRun, PipingModel } from '@aec/plant/types';
import { apply, data } from '../../../helpers/commandAssertions';
import { routedPumpToVessel } from './rteFixtures';

const piping = (doc: CadDocument): PipingModel => doc.plant?.piping as PipingModel;
const pis = (doc: CadDocument, runId: string): number[][] => (piping(doc).runs[runId] as PipeRun).pis.map((point) => [...point]);

describe('update_nozzle: the run follows the nozzle', () => {
  it('a small projection change follows through the run: it stays derived, its pipe length changes by the nozzle move and it stays closed', () => {
    const base = routedPumpToVessel();
    const length = (doc: CadDocument): number =>
      data<{ pipePieces: Array<{ cutLengthMm: number }> }>(doc, 'piping_takeoff', {}).pipePieces.reduce(
        (sum, piece) => sum + piece.cutLengthMm,
        0,
      );
    const moved = apply(base.doc, 'update_nozzle', { equipment: 'V-101', mark: 'N1', projection: 1100 });
    expect((piping(moved).runs[base.runId] as PipeRun).broken).toBeUndefined();
    expect(pis(moved, base.runId)).toHaveLength(pis(base.doc, base.runId).length);
    expect(length(moved) - length(base.doc)).toBeCloseTo(-100, 6);
    expect(data<{ issues: Array<{ code: string }> }>(moved, 'check_piping', {}).issues.map((issue) => issue.code)).not.toContain(
      'RTE_OPEN_END',
    );
  });

  it('a move beyond what the run absorbs breaks it with RTE_STRETCH_FAILED and putting the nozzle back restores the run', () => {
    const base = routedPumpToVessel();
    const broken = apply(base.doc, 'update_nozzle', { equipment: 'V-101', mark: 'N1', projection: 4200 });
    expect((piping(broken).runs[base.runId] as PipeRun).broken?.code).toBe('RTE_STRETCH_FAILED');
    const back = apply(broken, 'update_nozzle', { equipment: 'V-101', mark: 'N1', projection: 1000 });
    expect((piping(back).runs[base.runId] as PipeRun).broken).toBeUndefined();
    expect(pis(back, base.runId)).toEqual(pis(base.doc, base.runId));
  });
});
