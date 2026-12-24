// "+ New …" at the end of a list: the creating form stays folded until it is wanted, so a panel opens on what exists.

import React from 'react';
import { Icon } from '@ui/components/Icon';

interface NewItemProps {
  /** "New material", "Bind a broker"… */
  label: string;
  /** Open from the start: the form is the only thing to do here. */
  startOpen?: boolean;
  testId?: string;
  children: React.ReactNode;
}

export function NewItem({ label, startOpen = false, testId, children }: NewItemProps): React.ReactElement {
  return (
    <details className="new-item" open={startOpen} data-testid={testId}>
      <summary className="new-item__summary">
        <Icon name="plus" size={14} />
        {label}
      </summary>
      {children}
    </details>
  );
}
