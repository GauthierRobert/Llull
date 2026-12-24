// The "Cases" section of the Analysis panel: one row per analysis set up in the document.

import React from 'react';
import type { AnalysisType } from '@core/model/analysis';
import { ListRow, PanelEmpty, PanelSection } from '@ui/kit/PanelParts';
import type { AnalysisListItem } from '@ui/viewModel/analysis/analysisData';
import { ANALYSIS_KIND } from '@ui/studies/studyList';
import { PartStudyCards } from '@ui/studies/StudyCard';
import { AnalysisStateBadge } from './AnalysisStateBadge';

interface AnalysisCaseListProps {
  list: readonly AnalysisListItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function AnalysisCaseList({ list, selectedId, onSelect }: AnalysisCaseListProps): React.ReactElement {
  return (
    <PanelSection title="Studies">
      {list.length === 0 ? (
        <>
          <PanelEmpty
            compact
            icon="wireframe"
            message="Nothing tested yet"
            hint="Ask whether a part holds, vibrates, buckles or overheats: click where it is held and loaded, then run."
          />
          <PartStudyCards />
        </>
      ) : (
        <ul className="panel__list" aria-label="Analyses">
          {list.map((item) => (
            <ListRow
              key={item.id}
              testId={`analysis-row-${item.id}`}
              buttonTestId={`analysis-open-${item.id}`}
              selected={item.id === selectedId}
              current={item.id === selectedId}
              label={`Open analysis ${item.name}`}
              onSelect={() => onSelect(item.id)}
            >
              <span className="study-row__text">
                <span className="panel__row-main">{item.name}</span>
                <span className="panel__row-meta">{ANALYSIS_KIND[item.type as AnalysisType] ?? item.type}</span>
              </span>
              <AnalysisStateBadge state={item.state} testId={`analysis-state-${item.id}`} />
            </ListRow>
          ))}
        </ul>
      )}
    </PanelSection>
  );
}
