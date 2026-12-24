// Ashby chart from material_chart_data: candidates as points on log-log axes, the objective's index guide line through the best candidate.

import React from 'react';
import { formatTick } from '@ui/viewModel/seriesMath';
import { plotAshby, type ChartView, type PlotFrame } from './selectionData';

const FRAME: PlotFrame = { width: 280, height: 180, left: 38, right: 10, top: 10, bottom: 26 };

export function AshbyChart({ chart, xLabel, yLabel }: { chart: ChartView; xLabel: string; yLabel: string }): React.ReactElement {
  const plot = plotAshby(chart, FRAME);
  return (
    <figure className="series-chart ashby" data-testid="ashby-chart">
      <svg viewBox={`0 0 ${FRAME.width} ${FRAME.height}`} role="img" aria-label={`Ashby chart: ${yLabel} against ${xLabel}, log axes`}>
        <line
          className="series-chart__axis"
          x1={FRAME.left}
          y1={FRAME.height - FRAME.bottom}
          x2={FRAME.width - FRAME.right}
          y2={FRAME.height - FRAME.bottom}
        />
        <line className="series-chart__axis" x1={FRAME.left} y1={FRAME.top} x2={FRAME.left} y2={FRAME.height - FRAME.bottom} />
        {plot.xTicks.map((tick) => (
          <text key={`x${tick.value}`} className="series-chart__tick" x={tick.at} y={FRAME.height - FRAME.bottom + 11} textAnchor="middle">
            {formatTick(tick.value)}
          </text>
        ))}
        {plot.yTicks.map((tick) => (
          <text key={`y${tick.value}`} className="series-chart__tick" x={FRAME.left - 4} y={tick.at + 3} textAnchor="end">
            {formatTick(tick.value)}
          </text>
        ))}
        <text className="series-chart__tick" x={FRAME.width - FRAME.right} y={FRAME.height - 3} textAnchor="end">
          {xLabel}
        </text>
        <text className="series-chart__tick" x={FRAME.left + 4} y={FRAME.top + 6}>
          {yLabel}
        </text>
        {plot.guides.map((guide) => (
          <line
            key={guide.case}
            className="ashby__guide"
            data-testid={`ashby-guide-${guide.case}`}
            x1={guide.x1}
            y1={guide.y1}
            x2={guide.x2}
            y2={guide.y2}
          />
        ))}
        {plot.points.map((point) => (
          <circle
            key={point.material}
            className={point.unverified ? 'ashby__point ashby__point--unverified' : 'ashby__point'}
            data-testid={`ashby-point-${point.material}`}
            cx={point.cx}
            cy={point.cy}
            r={4}
          >
            <title>{point.material}</title>
          </circle>
        ))}
      </svg>
      <figcaption className="panel__section-hint">
        {chart.points.length} plotted · log axes ({chart.xUnit || '—'} / {chart.yUnit || '—'})
        {chart.excluded.length > 0 ? ` · ${chart.excluded.length} not plotted (missing value)` : ''}
        {plot.guides.length > 0 ? ' · dashed line: index guide through the best candidate' : ''}
      </figcaption>
    </figure>
  );
}
