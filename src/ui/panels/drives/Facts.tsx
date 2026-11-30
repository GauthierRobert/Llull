// Label / value rows of a motor, drive or run (one definition list).

import React from 'react';
import type { Fact } from '@ui/panels/motorSummary';

export function Facts({ facts, testId }: { facts: readonly Fact[]; testId: string }): React.ReactElement {
  return (
    <dl className="physics-facts" data-testid={testId}>
      {facts.map((fact) => (
        <React.Fragment key={fact.label}>
          <dt>{fact.label}</dt>
          <dd>{fact.value}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}
