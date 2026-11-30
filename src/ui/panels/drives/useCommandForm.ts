// Dispatch of a form: the command's own refusal text is shown as the error, its summary as the status. The form never builds an entity.

import { useState } from 'react';
import { useStore } from '@ui/store';
import type { FormResult } from './driveForms';

export interface CommandForm {
  readonly error: string;
  readonly status: string;
  /** Dispatches a built form; a form error is shown and nothing is sent. `onDone` runs after the command changed the document. */
  readonly submit: (command: string, built: FormResult, onDone?: () => void) => void;
}

export function useCommandForm(): CommandForm {
  const dispatch = useStore((state) => state.dispatch);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const submit = (command: string, built: FormResult, onDone?: () => void): void => {
    if ('error' in built) {
      setStatus('');
      setError(built.error);
      return;
    }
    setError('');
    void dispatch(command, built.params, {
      onResult: ({ summary, changed }) => {
        setError(changed ? '' : summary);
        setStatus(changed ? summary : '');
        if (changed) onDone?.();
      },
    });
  };
  return { error, status, submit };
}
