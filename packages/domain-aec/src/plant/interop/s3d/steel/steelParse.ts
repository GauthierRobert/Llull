/** Single-entry parse caches for the written steel files: the L0 / L4 rules and the self-check read the same text several times. */

import { readCis2, type Cis2Read } from './cis2Read';
import { readSdnf, type SdnfRead } from './sdnfRead';

let lastCis2: { readonly text: string; readonly read: Cis2Read } | null = null;
let lastSdnf: { readonly text: string; readonly read: SdnfRead } | null = null;

export function cachedCis2(text: string): Cis2Read {
  if (lastCis2?.text !== text) lastCis2 = { text, read: readCis2(text) };
  return lastCis2.read;
}

export function cachedSdnf(text: string): SdnfRead {
  if (lastSdnf?.text !== text) lastSdnf = { text, read: readSdnf(text) };
  return lastSdnf.read;
}
