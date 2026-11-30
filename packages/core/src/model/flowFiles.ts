/** Content-addressed binary flow files of this machine (12 CFD M3a: `slice.bin` / `streamlines.bin` a query stored): the read-only port a host installs (`ExecutionContext.flowFiles`). */

/** The query that stored a file: the result bundle it was sampled from, and which transport. */
export interface FlowFileOwner {
  readonly resultsHash: string;
  readonly kind: 'slice' | 'streamlines' | 'surface';
}

type FlowFileRead =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly owners: readonly FlowFileOwner[] }
  | { readonly ok: false; readonly reason: 'missing' | 'too_large' };

export interface FlowFilePort {
  /** The verified bytes of the stored file with this sha256 (64 lower-case hex) and the results / kinds that stored it (none for a file stored before they were recorded); `too_large` above the host cap, `missing` when absent or damaged. */
  get(sha256: string): FlowFileRead;
}
