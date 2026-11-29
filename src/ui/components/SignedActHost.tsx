// Signs a human gate the user filled in the command palette (accept_corrosion_item, dispose_bond_check, accept_registration…): SignActDialog asks the local
// backend for the signature over the act's exact params, then the command is dispatched with it as `confirmation`. The gate stays in the command.

import React, { useMemo } from 'react';
import { getCommand } from '@core/commands/registry';
import { SignActDialog } from '@ui/components/SignActDialog';
import { usePaletteStore, useStore } from '@ui/store';

export function SignedActHost(): React.ReactElement | null {
  const request = usePaletteStore((s) => s.signing);
  // a host-stamped act (issue_pid_sheet) signs its `at`: fixed here once, so the signed and the dispatched params are the same
  const params = useMemo(
    () =>
      request === null
        ? null
        : request.params['at'] === undefined && getCommand(request.command)?.paramsSchema.properties['at'] !== undefined
          ? { ...request.params, at: new Date().toISOString() }
          : request.params,
    [request],
  );
  if (request === null || params === null) return null;
  const { command } = request;
  const done = (): void => usePaletteStore.getState().requestSigning(null);
  return (
    <SignActDialog
      onClose={done}
      request={{
        title: `Sign: ${command}`,
        summary: `The signature covers exactly these parameters and the finding as it is now: ${JSON.stringify(params)}. It is single use and only a trusted key counts.`,
        act: command,
        serverAct: { command, params },
        onSigned: (confirmation) =>
          void useStore
            .getState()
            .dispatch(
              command,
              { ...params, confirmation },
              {
                onResult: ({ summary, changed }) =>
                  usePaletteStore.getState().showResult({ commandName: command, summary, failed: !changed }),
              },
            ),
      }}
    />
  );
}
