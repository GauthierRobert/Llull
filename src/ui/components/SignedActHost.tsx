// Signs a human gate the user filled in the command palette (accept_corrosion_item, dispose_bond_check, accept_registration…): SignActDialog asks the local
// backend for the signature over the act's exact params, then the command is dispatched with it as `confirmation`. The gate stays in the command.

import React from 'react';
import { SignActDialog } from '@ui/components/SignActDialog';
import { usePaletteStore, useStore } from '@ui/store';

export function SignedActHost(): React.ReactElement | null {
  const request = usePaletteStore((s) => s.signing);
  if (request === null) return null;
  const { command, params } = request;
  const done = (): void => usePaletteStore.getState().requestSigning(null);
  return (
    <SignActDialog
      onClose={done}
      request={{
        title: `Sign: ${command}`,
        summary: `The signature covers exactly these parameters and the finding as it is now: ${JSON.stringify(params)}. It is single use and only a trusted key counts.`,
        act: command,
        serverAct: { command, params },
        // a host-stamped act (issue_pid_sheet) signs the `at` the backend stamped: it comes back with the signature and is dispatched as signed
        onSigned: (confirmation, stamped) =>
          void useStore
            .getState()
            .dispatch(
              command,
              { ...params, ...stamped, confirmation },
              {
                onResult: ({ summary, changed }) =>
                  usePaletteStore.getState().showResult({ commandName: command, summary, failed: !changed }),
              },
            ),
      }}
    />
  );
}
