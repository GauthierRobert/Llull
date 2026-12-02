// Dispatch, then (only while mounted) `onChanged(summary)` when the document changed or `onRefused(summary)` otherwise.

import { useCallback } from 'react';
import { useStore } from '@ui/store';
import { useIsMounted } from '@ui/hooks/useIsMounted';

export function useDispatchThen(): (
  command: string,
  params: unknown,
  onChanged: (summary: string) => void,
  onRefused?: (summary: string) => void,
) => void {
  const dispatch = useStore((s) => s.dispatch);
  const isMounted = useIsMounted();
  return useCallback(
    (command, params, onChanged, onRefused) =>
      dispatch(command, params, {
        onResult: ({ summary, changed }) => {
          if (!isMounted()) return;
          if (changed) onChanged(summary);
          else onRefused?.(summary);
        },
      }),
    [dispatch, isMounted],
  );
}
