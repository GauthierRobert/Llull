// Compact SVG chart of y against x (torque against speed): dotted series draw their samples, line series a polyline. Same frame, axes and
// category colours as SeriesChart; the legend names every series so colour is never the only cue.

import React from 'react';
import { ChartAxes } from '@ui/panels/ChartAxes';
import { decimatedIndices, formatTick } from '@ui/viewModel/seriesMath';
import type { XyLine } from './driveData';

const WIDTH = 260;
const HEIGHT = 120;
const PAD = { left: 40, right: 8, top: 8, bottom: 18 };
const MAX_DOTS = 400;
const DASHES = ['', '5 2', '1.5 2', '6 2 1.5 2'] as const;

interface Props {
  readonly lines: readonly XyLine[];
  readonly title: string;
  readonly xUnit: string;
  readonly yUnit: string;
  readonly testId: string;
}

export function XyChart({ lines, title, xUnit, yUnit, testId }: Props): React.ReactElement | null {
  const xs = lines.flatMap((line) => line.xs);
  const ys = lines.flatMap((line) => line.ys);
  if (xs.length === 0) return null;
  const xLow = Math.min(0, ...xs);
  const xHigh = Math.max(xLow + 1e-9, ...xs);
  const yLow = Math.min(0, ...ys);
  const yHigh = Math.max(yLow + 1e-9, ...ys);
  const x = (value: number): number => PAD.left + ((WIDTH - PAD.left - PAD.right) * (value - xLow)) / (xHigh - xLow);
  const y = (value: number): number => HEIGHT - PAD.bottom - ((HEIGHT - PAD.top - PAD.bottom) * (value - yLow)) / (yHigh - yLow);
  return (
    <figure className="series-chart" data-testid={testId}>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={`${title}: ${lines.map((line) => line.label).join(', ')}`}
        data-testid={`${testId}-plot`}
      >
        <ChartAxes
          frame={{ width: WIDTH, height: HEIGHT, pad: PAD }}
          baselineY={y(0)}
          yHigh={y(yHigh)}
          yLow={y(yLow)}
          highLabel={formatTick(yHigh)}
          lowLabel={formatTick(yLow)}
          endLabel={`${formatTick(xHigh)} ${xUnit}`}
        />
        {lines.map((line, index) => {
          const cls = `series-chart__line series-chart__line--${(index % 8) + 1}`;
          if (line.style === 'line')
            return (
              <path
                key={line.id}
                className={cls}
                strokeDasharray={DASHES[index % DASHES.length]}
                d={`M${line.xs.map((v, i) => `${x(v).toFixed(1)},${y(line.ys[i] ?? 0).toFixed(1)}`).join('L')}`}
              />
            );
          return (
            <g key={line.id} className={cls} data-testid={`${testId}-dots`}>
              {decimatedIndices(line.xs.length, MAX_DOTS).map((i) => (
                <circle key={i} cx={x(line.xs[i] ?? 0)} cy={y(line.ys[i] ?? 0)} r={1.6} fill="currentColor" stroke="none" />
              ))}
            </g>
          );
        })}
      </svg>
      <figcaption className="series-chart__legend">
        {lines.map((line, index) => (
          <span key={line.id} className="series-chart__key">
            <svg className={`series-chart__swatch series-chart__line--${(index % 8) + 1}`} width="14" height="4" aria-hidden="true">
              <line x1="0" y1="2" x2="14" y2="2" strokeDasharray={line.style === 'line' ? DASHES[index % DASHES.length] : '1 2'} />
            </svg>
            {line.label}
          </span>
        ))}
        <span className="series-chart__key">
          {title} ({yUnit})
        </span>
      </figcaption>
    </figure>
  );
}
