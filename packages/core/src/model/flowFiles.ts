/** Content-addressed binary flow files of this machine (12 CFD M3a: `slice.bin` / `streamlines.bin` a query stored): the read-only port a host installs (`ExecutionContext.flowFiles`). */

export interface FlowFilePort {
  /** The verified bytes of the stored file with this sha256 (64 lower-case hex), or null when absent or damaged. */
  get(sha256: string): Uint8Array | null;
}
