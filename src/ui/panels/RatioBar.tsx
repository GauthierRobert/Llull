// A thin horizontal bar comparing one value with a reference (a peak, an allowable): the eye compares lengths faster than digits.

import React from 'react';
import { classNames } from '@ui/classNames';
import type { StatusTone } from '@ui/panels/PanelParts';

interface RatioBarProps {
  /** value / reference; `span` fills the bar. Past the limit (or the span without one) the fill is striped. */
  ratio: number;
  tone?: StatusTone | 'accent';
  /** A tick at this ratio (e.g. 1 = the allowable when the bar spans 0 … 1.25). */
  limit?: number;
  /** Ratio that fills the whole bar (default 1). */
  span?: number;
  label: string;
}

export function RatioBar({ ratio, tone = 'accent', limit, span = 1, label }: RatioBarProps): React.ReactElement {
  const fill = Math.max(0, Math.min(1, ratio / span));
  const style = { '--ratio-fill': `${(fill * 100).toFixed(1)}%` } as React.CSSProperties;
  const limitStyle =
    limit === undefined ? undefined : ({ '--ratio-limit': `${((limit / span) * 100).toFixed(1)}%` } as React.CSSProperties);
  return (
    <span
      className={classNames('ratio-bar', `ratio-bar--${tone}`, ratio > (limit ?? span) && 'ratio-bar--over')}
      role="img"
      aria-label={label}
      style={style}
    >
      <span className="ratio-bar__fill" />
      {limitStyle !== undefined && <span className="ratio-bar__limit" style={limitStyle} />}
    </span>
  );
}
