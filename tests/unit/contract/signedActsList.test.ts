/** SIG-UI: the acts the desktop signs through `/signing/sign` kind act are listed twice (server PROBED_ACTS, UI SERVER_SIGNED_ACTS): the lists must be equal. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SERVER_SIGNED_ACTS } from '@ui/services/signing';

const namesIn = (file: string, marker: string): string[] => {
  const text = readFileSync(file, 'utf8');
  const start = text.indexOf(marker);
  const block = text.slice(start, text.indexOf(']', start));
  return [...block.matchAll(/'([a-z_]+)'/g)].map((match) => match[1] ?? '').sort();
};

describe('desktop-signed acts', () => {
  it('the UI list equals the server probe list', () => {
    const server = namesIn('server/src/plm/gateProbe.ts', 'PROBED_ACTS');
    expect(server).toHaveLength(10);
    expect([...SERVER_SIGNED_ACTS].sort()).toEqual(server);
  });
});
