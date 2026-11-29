/** The kernel's own report that an exchange call was stopped at its deadline (`GeometryKernel.lastRefusal()`, `KRN_TIMEOUT: …`), for the commands that read or write STEP / IGES. */

/** `KRN_TIMEOUT` text of a kernel refusal (`kernel.lastRefusal?.() ?? null`) when the call was stopped for time, else null. */
export function kernelTimeoutOf(refusal: string | null): string | null {
  return refusal !== null && refusal.includes('KRN_TIMEOUT') ? refusal.slice(refusal.indexOf('KRN_TIMEOUT')) : null;
}
