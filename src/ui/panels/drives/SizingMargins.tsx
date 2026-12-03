// The sizing margins of one motor (size_drive): per factor, how much of the motor's capacity the duty uses, as a bar with a tick at the
// capacity, and the margin in words. margin = capacity / demand − 1, so the share used is 1 / (1 + margin).

import React from 'react';
import { formatQuantity } from '@dynamics/index';
import { RatioBar } from '@ui/panels/RatioBar';
import type { StatusTone } from '@ui/panels/PanelParts';
import type { SizingView } from './driveData';

const BAR_SPAN = 1.25;

const usedShare = (margin: number): number => (margin <= -1 ? BAR_SPAN : 1 / (1 + margin));

function toneOf(sizing: SizingView, factor: string, margin: number): StatusTone {
  if (margin < 0) return 'bad';
  return sizing.verdict === 'marginal' && sizing.limiting?.factor === factor ? 'warn' : 'ok';
}

export function SizingMargins({ sizing }: { sizing: SizingView }): React.ReactElement | null {
  if (sizing.margins.length === 0) return null;
  const ordered = [...sizing.margins].sort((a, b) => a.margin - b.margin);
  return (
    <ul className="drive-margins" aria-label="Sizing margins, tightest first" data-testid={`drive-margins-${sizing.motor}`}>
      {ordered.map(({ factor, margin }) => {
        const name = factor.replaceAll('_', ' ');
        const used = usedShare(margin);
        return (
          <li key={factor} className="drive-margins__row">
            <span className="drive-margins__name">Margin {name}</span>
            <RatioBar
              ratio={used}
              span={BAR_SPAN}
              limit={1}
              tone={toneOf(sizing, factor, margin)}
              label={`${name}: ${formatQuantity(used * 100)} % of the capacity used`}
            />
            <span className="drive-margins__value">
              {margin >= 0 ? '+' : ''}
              {formatQuantity(margin * 100)} %
            </span>
          </li>
        );
      })}
    </ul>
  );
}
