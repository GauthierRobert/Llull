/** SIG-UI: the acts the desktop signs through `/signing/sign` kind act are listed twice (server PROBED_ACTS, UI SERVER_SIGNED_ACTS): the lists must be equal. */
import { describe, expect, it } from 'vitest';
import { SERVER_SIGNED_ACTS } from '@ui/services/signing';
import { PROBED_ACTS } from '../../../server/src/plm/gateProbe';

describe('desktop-signed acts', () => {
  it('the UI list equals the server probe list', () => {
    expect([...SERVER_SIGNED_ACTS].sort()).toEqual([...PROBED_ACTS].sort());
  });
});
