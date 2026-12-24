// One question a study answers, as a button that starts it.

import React from 'react';
import { Icon } from '@ui/components/Icon';
import { startStudy } from './startStudy';
import { availableTemplates, type StudyTemplate } from './studyCatalog';

export function StudyCard({ template }: { template: StudyTemplate }): React.ReactElement {
  return (
    <button type="button" className="study-card" data-testid={`study-start-${template.id}`} onClick={() => startStudy(template)}>
      <span className="study-card__icon">
        <Icon name={template.icon} size={18} />
      </span>
      <span className="study-card__text">
        <span className="study-card__question">{template.question}</span>
        <span className="study-card__answer">{template.answer}</span>
      </span>
    </button>
  );
}

/** The questions about one part (strength, vibration, buckling, heat): the empty state of the Stress & heat panel. */
export function PartStudyCards(): React.ReactElement {
  return (
    <div className="study-cards">
      {availableTemplates()
        .filter((template) => template.start.kind === 'part')
        .map((template) => (
          <StudyCard key={template.id} template={template} />
        ))}
    </div>
  );
}
