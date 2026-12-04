// The grid study at a glance: the studied quantity against the cell size (fine → coarse), and the extrapolated value at zero cell size
// as a dashed line. A study that converges reads as points closing in on the line from the right.

import React from 'react';
import { num, type StudyView } from './flowData';

const WIDTH = 280;
const HEIGHT = 124;
const PAD = { left: 44, right: 12, top: 12, bottom: 26 } as const;

interface Point {
  readonly x: number;
  readonly y: number;
}

export function GridConvergenceChart({ view }: { view: StudyView }): React.ReactElement | null {
  const levels = view.levels;
  if (levels.length < 2) return null;
  const values = [...levels.map((level) => level.value), ...(view.extrapolated === null ? [] : [view.extrapolated])];
  const low = Math.min(...values);
  const high = Math.max(...values);
  const pad = high === low ? Math.abs(high) * 0.05 || 1 : (high - low) * 0.15;
  const yMin = low - pad;
  const yMax = high + pad;
  const xMax = Math.max(...levels.map((level) => level.cellM)) * 1.08;
  const at = (cellM: number, value: number): Point => ({
    x: PAD.left + (cellM / xMax) * (WIDTH - PAD.left - PAD.right),
    y: PAD.top + ((yMax - value) / (yMax - yMin)) * (HEIGHT - PAD.top - PAD.bottom),
  });
  const points = [...levels].sort((a, b) => a.cellM - b.cellM).map((level) => ({ level, ...at(level.cellM, level.value) }));
  const extrapolated = view.extrapolated === null ? null : at(0, view.extrapolated);
  const baseline = HEIGHT - PAD.bottom;
  const label = `${view.quantityLabel} against cell size: ${levels.map((level) => `${level.cellText} ${level.valueText}`).join(', ')}${
    view.extrapolated === null ? '' : `; extrapolated ${num(view.extrapolated)}`
  }`;

  return (
    <figure className="grid-chart" data-testid="flow-study-chart">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={label}>
        <line className="grid-chart__axis" x1={PAD.left} y1={baseline} x2={WIDTH - PAD.right} y2={baseline} />
        <line className="grid-chart__axis" x1={PAD.left} y1={PAD.top} x2={PAD.left} y2={baseline} />
        <text className="grid-chart__tick" x={PAD.left - 4} y={PAD.top + 4} textAnchor="end">
          {num(yMax)}
        </text>
        <text className="grid-chart__tick" x={PAD.left - 4} y={baseline} textAnchor="end">
          {num(yMin)}
        </text>
        <text className="grid-chart__tick" x={PAD.left} y={HEIGHT - 6}>
          0
        </text>
        <text className="grid-chart__tick" x={WIDTH - PAD.right} y={HEIGHT - 6} textAnchor="end">
          cell size →
        </text>
        {extrapolated !== null && (
          <>
            <line className="grid-chart__extrapolated" x1={PAD.left} y1={extrapolated.y} x2={WIDTH - PAD.right} y2={extrapolated.y} />
            <circle className="grid-chart__target" cx={extrapolated.x} cy={extrapolated.y} r={4} />
          </>
        )}
        <polyline className="grid-chart__line" points={points.map((point) => `${point.x},${point.y}`).join(' ')} />
        {points.map((point) => (
          <circle
            key={point.level.key}
            className={point.level.converged ? 'grid-chart__point' : 'grid-chart__point grid-chart__point--unconverged'}
            cx={point.x}
            cy={point.y}
            r={3.5}
          />
        ))}
      </svg>
      <figcaption className="analysis__hint">
        {view.extrapolated === null
          ? `${view.quantityLabel} per grid level, finest on the left.`
          : `${view.quantityLabel} per grid level; dashed: extrapolated to zero cell size.`}
      </figcaption>
    </figure>
  );
}
