// Live readout of the continuous measure tool (2D): last segment, running total, vertex angle. Keep stores one measurement (add_measurement via
// dispatch); the tool stays armed and the chain keeps accumulating. Esc clears the chain, then ends the tool (useToolKeys).

import React from 'react';
import type { Vec2 } from '@core/model/types';
import { useStore } from '@ui/store';
import { chainReadout } from './measureChain';

interface MeasureChainHudProps {
  points: ReadonlyArray<Vec2>;
}

export function MeasureChainHud({ points }: MeasureChainHudProps): React.ReactElement {
  const dispatch = useStore((s) => s.dispatch);
  const units = useStore((s) => s.document.units);
  const displayPrecision = useStore((s) => s.document.displayPrecision);
  const readout = chainReadout(units, points);
  const digits = (n: number): string => n.toFixed(displayPrecision);
  const last = readout.segments.at(-1);
  return (
    <div className="measure-chain" role="status" aria-label="Continuous measure">
      <div className="measure-chain__title">Measure · click points · Esc ends</div>
      {last === undefined ? (
        <div className="measure-chain__row">Pick a first point.</div>
      ) : (
        <>
          <div className="measure-chain__row">
            Segment {readout.segments.length}: <strong>{digits(last)}</strong> {units}
          </div>
          <div className="measure-chain__row">
            Total: <strong>{digits(readout.total)}</strong> {units}
          </div>
          {readout.angle !== null && (
            <div className="measure-chain__row">
              Angle: <strong>{digits(readout.angle)}</strong>°
            </div>
          )}
        </>
      )}
      <div className="measure-chain__actions">
        <button
          type="button"
          className="btn btn--sm btn--primary"
          disabled={readout.keepDistance === null}
          onClick={() => readout.keepDistance !== null && dispatch('add_measurement', readout.keepDistance)}
        >
          Keep distance
        </button>
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          disabled={readout.keepAngle === null}
          onClick={() => readout.keepAngle !== null && dispatch('add_measurement', readout.keepAngle)}
        >
          Keep angle
        </button>
      </div>
    </div>
  );
}
