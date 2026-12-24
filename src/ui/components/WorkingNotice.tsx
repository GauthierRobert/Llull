// "Design portal frames…" with Cancel, over the model, while a command this window sent takes more than a moment.

import React from 'react';
import { cancelCommand } from '@ui/store/commandCancel';
import { useRunningCommandStore } from '@ui/store/runningCommandStore';
import { commandLabel } from '@ui/components/commandPalette/paramForm';

export function WorkingNotice(): React.ReactElement | null {
  const command = useRunningCommandStore((s) => s.commands[0]);
  if (command === undefined) return null;
  return (
    <div className="working-notice" role="status" data-testid="working-notice">
      <span className="working-notice__spinner" aria-hidden="true" />
      <span>{commandLabel(command.name)}…</span>
      <button type="button" className="working-notice__cancel" onClick={() => cancelCommand(command.commandId)}>
        Cancel
      </button>
    </div>
  );
}
