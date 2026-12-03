/** PHY-16 M3 fixture: the nonlinear bar with a rotation step of the x = 2 face and a release step. */
import type { CadDocument } from '@core/model/types';
import { X2_NODES, mustRun } from '../deckFixtures';
import { nonlinearBar, step } from './support';

export const INCREMENTS = { initialIncrement: 0.1, minIncrement: 0.001, maxIncrement: 0.25, maxIncrements: 50 } as const;

export interface Rotated {
  readonly doc: CadDocument;
  readonly analysisId: string;
  readonly boxId: string;
  readonly rotate: string;
  readonly release: string;
  readonly sets: Record<string, number[]>;
}

/** The nonlinear bar with a rotation step of the x = 2 face about `axis` through `axisPoint` and a release step (load control, no multipliers). */
export function rotatedBar(rotation: Record<string, unknown> = {}): Rotated {
  const bar = nonlinearBar();
  let doc = mustRun(bar.doc, 'set_nonlinear_controls', { analysisId: bar.analysisId, nlgeom: true, outputIncrements: 'all' });
  const rotate = step(doc, 'add_analysis_step', {
    analysisId: bar.analysisId,
    name: 'bend',
    multipliers: {},
    control: {
      kind: 'rotation',
      target: { entityId: bar.boxId, facesNear: [[2, 0.5, 0.5]] },
      axisPoint: [0, 0, 0],
      axis: [0, 0, 1],
      angleDeg: 60,
      ...INCREMENTS,
      ...rotation,
    },
  });
  const release = step(rotate.doc, 'add_analysis_step', {
    analysisId: bar.analysisId,
    name: 'release',
    multipliers: {},
    control: { kind: 'load', ...INCREMENTS },
  });
  doc = release.doc;
  return {
    doc,
    analysisId: bar.analysisId,
    boxId: bar.boxId,
    rotate: rotate.id,
    release: release.id,
    sets: { ...bar.sets, [`S_${rotate.id}`]: X2_NODES },
  };
}
