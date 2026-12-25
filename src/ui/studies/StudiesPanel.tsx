// The front door of the Analyze workspace: the studies already in the document with their state, and what else can be found out, phrased
// as questions. Picking a question starts the study on the selected part, or asks which part first.

import React, { useMemo } from 'react';
import { classNames } from '@ui/classNames';
import { Icon } from '@ui/components/Icon';
import { ListRow, PanelHeader, PanelSection, StatusChip } from '@ui/panels/PanelParts';
import { useStore } from '@ui/store';
import { useStudyRequestStore } from '@ui/store/studyRequestStore';
import { useDocumentWithoutSelection } from '@ui/store/useDocumentWithoutSelection';
import { SpecificStudies } from './SpecificStudies';
import { StudyCard } from './StudyCard';
import { studySolids, type PartStudyType } from './partStudy';
import { openStudyRow, startPartStudy } from './startStudy';
import { STUDY_GROUPS, availableTemplates } from './studyCatalog';
import { listStudies } from './studyList';

/** "Which part?": shown when a study was asked for and the model holds several solids with none selected. */
function PartChoice({ type }: { type: PartStudyType }): React.ReactElement {
  const document = useDocumentWithoutSelection();
  const solids = studySolids(document);
  const cancel = (): void => useStudyRequestStore.getState().ask(null);
  return (
    <PanelSection title="Which part?" testId="study-part-choice">
      {solids.length === 0 ? (
        <p className="study-note">Add a solid first: a study needs something to test.</p>
      ) : (
        <>
          <p className="study-note">Click a part here, or select it on the model and pick the question again.</p>
          <ul className="panel__list study-parts" aria-label="Parts to study">
            {solids.map((id) => (
              <ListRow key={id} onSelect={() => startPartStudy(type, [id])}>
                <span className="panel__row-main">{document.entities[id]?.name ?? id}</span>
              </ListRow>
            ))}
          </ul>
        </>
      )}
      <button type="button" className="btn btn--ghost btn--sm" onClick={cancel}>
        Cancel
      </button>
    </PanelSection>
  );
}

export function StudiesPanel({ className }: { className?: string }): React.ReactElement {
  const document = useDocumentWithoutSelection();
  const asked = useStudyRequestStore((s) => s.type);
  const specific = useStudyRequestStore((s) => s.specific);
  const studies = useMemo(() => listStudies(document), [document]);
  const templates = availableTemplates();
  const selectedName = useStore((s) => {
    const [id] = s.document.selection;
    return s.document.selection.length === 1 && id !== undefined ? s.document.entities[id]?.name : undefined;
  });

  // In place of the gallery, not above it: the gallery is scrolled to its last question when this opens.
  if (specific)
    return (
      <aside key="specific" className={classNames('panel studies-panel', className)} aria-label="Studies" data-testid="studies-panel">
        <PanelHeader title="Studies" />
        <SpecificStudies />
      </aside>
    );
  return (
    <aside key="all" className={classNames('panel studies-panel', className)} aria-label="Studies" data-testid="studies-panel">
      <PanelHeader title="Studies" count={studies.length} countLabel={`${studies.length} studies`} />
      {asked !== null && <PartChoice type={asked} />}
      {studies.length > 0 && (
        <PanelSection title="In this model">
          <ul className="panel__list" aria-label="Studies in this model">
            {studies.map((study) => (
              <ListRow
                key={study.key}
                testId={`study-row-${study.key}`}
                label={`Open ${study.name}, ${study.kind}, ${study.status.text}`}
                onSelect={() => openStudyRow(study)}
              >
                <Icon name={study.icon} size={15} />
                <span className="study-row__text">
                  <span className="panel__row-main">{study.name}</span>
                  <span className="panel__row-meta">{study.kind}</span>
                </span>
                <StatusChip tone={study.status.tone} text={study.status.text} />
              </ListRow>
            ))}
          </ul>
        </PanelSection>
      )}
      <div className="study-gallery" data-testid="study-gallery">
        <p className="study-gallery__lead">
          {selectedName === undefined ? 'What do you want to find out?' : `What do you want to find out about ${selectedName}?`}
        </p>
        {STUDY_GROUPS.map(({ id, label }) => {
          const own = templates.filter((template) => template.group === id);
          if (own.length === 0) return null;
          return (
            <section key={id} className="study-gallery__group" aria-label={label}>
              <h3 className="study-gallery__title">{label}</h3>
              {own.map((template) => (
                <StudyCard key={template.id} template={template} />
              ))}
            </section>
          );
        })}
      </div>
    </aside>
  );
}
