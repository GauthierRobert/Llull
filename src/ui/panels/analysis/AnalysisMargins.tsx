// Margins of safety of a solved static / thermo_static case: compute_margins (read-only, server-side when online), read worst first.
// Computed by llull, not approved: every row waits for a qualified engineer.

import React, { useMemo } from 'react';
import type { AnalysisCase } from '@core/model/analysis';
import { PanelSection, StatusLine } from '@ui/kit/PanelParts';
import { useStore } from '@ui/store';
import { MarginLadder } from './MarginLadder';
import { parseMargins } from './marginsData';
import { useHostQuery } from '@ui/hooks/useHostQuery';

export function AnalysisMargins({ analysisCase }: { analysisCase: AnalysisCase }): React.ReactElement {
  const document = useStore((s) => s.document);
  const { id, marginalBand } = analysisCase;
  const params = useMemo(() => ({ analysisId: id, ...(marginalBand === undefined ? {} : { marginalBand }) }), [id, marginalBand]);
  const answer = useHostQuery('compute_margins', params, document);
  const view = answer.status === 'done' && !answer.isError ? parseMargins(answer.data) : null;

  return (
    <PanelSection
      title="Margins of safety"
      {...(view === null ? {} : { count: view.rows.length, countLabel: `${view.rows.length} margins` })}
      hint="Worst first. The bar is the share of the allowable used; the tick marks the allowable."
    >
      {answer.status === 'loading' && <StatusLine text="Computing margins…" />}
      {answer.status === 'done' && view === null && <StatusLine text={answer.summary} testId="analysis-margins-refused" />}
      {view !== null && <MarginLadder view={view} />}
    </PanelSection>
  );
}
