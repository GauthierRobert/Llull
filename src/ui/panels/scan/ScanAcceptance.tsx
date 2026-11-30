// Scan acceptance (plant 10 SCN, AF-34): registrations and as-built extractions a qualified reviewer accepts for fabrication use. Accepting is a signed human act:
// the button opens the signing dialog (key of this machine + passphrase); the command receives the signature as `confirmation`, never a flag.

import React, { useState } from 'react';
import { SignActDialog, type SignActRequest } from '@ui/components/SignActDialog';
import { PanelSection, StatusChip } from '@ui/panels/PanelParts';
import { useStore } from '@ui/store';

interface Row {
  readonly id: string;
  readonly label: string;
  readonly status: string;
  readonly signer: string | null;
  readonly command: 'accept_registration' | 'accept_asbuilt_extraction';
  readonly param: 'registrationId' | 'extractionId';
}

export function ScanAcceptance(): React.ReactElement | null {
  const scan = useStore((s) => s.document.scan);
  const dispatch = useStore((s) => s.dispatch);
  const [signing, setSigning] = useState<SignActRequest | null>(null);
  const rows: Row[] = [
    ...Object.values(scan?.registrations ?? {}).map(
      (record): Row => ({
        id: record.id,
        label: `Registration ${record.id}`,
        status: record.status,
        signer: record.acceptedBy?.signer ?? null,
        command: 'accept_registration',
        param: 'registrationId',
      }),
    ),
    ...Object.values(scan?.extractions ?? {}).map(
      (record): Row => ({
        id: record.id,
        label: `Extraction ${record.id} (${record.kind === 'pipe' ? 'pipe' : 'steel member'})`,
        status: record.status,
        signer: record.acceptedBy?.signer ?? null,
        command: 'accept_asbuilt_extraction',
        param: 'extractionId',
      }),
    ),
  ];
  if (rows.length === 0) return null;

  const sign = (row: Row): void => {
    const params = { [row.param]: row.id };
    setSigning({
      title: `Accept ${row.label.toLowerCase()}`,
      summary: `Accepts ${row.label} for fabrication use. The signature covers the record as it is now and this document; it is single use.`,
      act: row.command,
      serverAct: { command: row.command, params },
      onSigned: (confirmation) => void dispatch(row.command, { ...params, confirmation }),
    });
  };

  return (
    <PanelSection
      title="Acceptance"
      count={rows.length}
      hint="A computed record is unverified until a qualified reviewer signs it. An agent cannot accept."
    >
      <ul className="panel__list">
        {rows.map((row) => (
          <li key={`${row.command}-${row.id}`} className="panel__row" data-testid={`scan-acceptance-${row.id}`}>
            <span>{row.label}</span>{' '}
            <StatusChip tone={row.status === 'accepted' ? 'ok' : 'warn'} text={row.status} testId={`scan-acceptance-status-${row.id}`} />
            {row.signer !== null && <span className="panel__section-hint"> by {row.signer}</span>}
            {row.status !== 'accepted' && (
              <button type="button" className="btn btn--ghost" data-testid={`scan-accept-${row.id}`} onClick={() => sign(row)}>
                Accept…
              </button>
            )}
          </li>
        ))}
      </ul>
      {signing !== null && <SignActDialog request={signing} onClose={() => setSigning(null)} />}
    </PanelSection>
  );
}
