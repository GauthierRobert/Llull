// "Something more specific": the special studies as questions. The chosen one asks for its few numbers and its part, then opens like any
// other study, with only the clicking (supports, loads) left to do.

import React, { useState } from 'react';
import { parseNumber } from '@ui/numberText';
import { LabeledInput } from '@ui/panels/LabeledInput';
import { LabeledSelect } from '@ui/panels/LabeledSelect';
import { ListRow, PanelSection } from '@ui/panels/PanelParts';
import { useStore } from '@ui/store';
import { useStudyRequestStore } from '@ui/store/studyRequestStore';
import { obviousParts, studySolids } from './partStudy';
import { readAnswers, SPECIFIC_STUDIES, type SpecificStudy } from './specificStudyList';
import { startPartStudy } from './startStudy';

function StudyQuestions({ study, onBack }: { study: SpecificStudy; onBack: () => void }): React.ReactElement {
  const document = useStore((s) => s.document);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState('');
  const solids = studySolids(document);
  const obvious = obviousParts(document);
  const partIds = solids.includes(picked) ? [picked] : obvious;
  const valueOf = (key: string, start: string): string => typed[key] ?? start;
  const answers = readAnswers(study, Object.fromEntries(study.questions.map(({ key, start }) => [key, parseNumber(valueOf(key, start))])));
  const problem =
    solids.length === 0
      ? 'Add a solid first: a study needs something to test.'
      : partIds.length === 0
        ? 'Choose the part.'
        : (study.lacks?.(document, partIds) ?? (typeof answers === 'string' ? answers : null));
  const start = (): void => {
    if (typeof answers === 'string') return;
    useStudyRequestStore.getState().showSpecific(false);
    startPartStudy(study.type, partIds, {
      params: study.params?.(answers) ?? {},
      actions: study.setUp?.(answers, document, partIds) ?? [],
    });
  };
  return (
    <PanelSection title={study.question} testId="specific-study">
      <p className="study-note">{study.answer}</p>
      <div className="panel__form guide-form">
        {solids.length > 1 && (
          <LabeledSelect
            label="Part"
            value={partIds.length === 1 ? (partIds[0] ?? '') : ''}
            options={solids.map((id): [string, string] => [id, document.entities[id]?.name ?? id])}
            blankLabel={partIds.length > 1 ? `${partIds.length} selected parts` : 'Choose…'}
            testId="specific-part"
            onChange={setPicked}
          />
        )}
        {study.questions.map(({ key, label, start: first }) => (
          <LabeledInput
            key={key}
            label={label}
            type="number"
            value={valueOf(key, first)}
            onChange={(value) => setTyped((current) => ({ ...current, [key]: value }))}
            testId={`specific-${key}`}
            inputProps={{ step: 'any' }}
          />
        ))}
        {problem !== null && <p className="study-note">{problem}</p>}
        <button
          type="button"
          className="btn btn--primary btn--sm"
          disabled={problem !== null}
          title={problem ?? 'Start the study'}
          data-testid="specific-start"
          onClick={start}
        >
          Start
        </button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onBack}>
          Back
        </button>
      </div>
    </PanelSection>
  );
}

export function SpecificStudies(): React.ReactElement {
  const [chosen, setChosen] = useState<SpecificStudy | null>(null);
  if (chosen !== null) return <StudyQuestions key={chosen.type} study={chosen} onBack={() => setChosen(null)} />;
  return (
    <PanelSection title="Something more specific" testId="specific-studies">
      <ul className="panel__list study-answers" aria-label="Special studies">
        {SPECIFIC_STUDIES.map((study) => (
          <ListRow key={study.type} testId={`specific-${study.type}`} onSelect={() => setChosen(study)}>
            <span className="study-row__text">
              <span className="panel__row-main">{study.question}</span>
              <span className="panel__row-meta">{study.answer}</span>
            </span>
          </ListRow>
        ))}
      </ul>
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => useStudyRequestStore.getState().showSpecific(false)}>
        All studies
      </button>
    </PanelSection>
  );
}
