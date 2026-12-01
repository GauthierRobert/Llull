import type { CommandResult } from './types';

const LISTED = 8;

/**
 * `result` annotated with the kernel-backed entities whose box fell back to the mesh / analytic estimate (a kernel refusal or timeout): the ids in the
 * summary (once, first ones) and in `data.boundsFallback` (all of them); a recorded (mutating) command also keeps them in its feature step
 * (`recordExtras.boundsFallback`) so a regeneration that measures differently is detectable; the recorded list is informational only (replay strips it and re-measures). Unchanged when no entity fell back.
 */
export function withBoundsFallback(result: CommandResult, ids: readonly string[], recorded: boolean): CommandResult {
  if (ids.length === 0) return result;
  const listed = ids.slice(0, LISTED).join(', ');
  const note = ` Bounds: the kernel did not answer for ${ids.length} kernel-backed part(s) (${listed}${ids.length > LISTED ? ', ...' : ''}); the mesh box (short by the chord error) was used for them and the rest of the run.`;
  const data = typeof result.data === 'object' && result.data !== null ? { ...result.data, boundsFallback: ids } : { boundsFallback: ids };
  return {
    ...result,
    summary: result.summary + note,
    data,
    ...(recorded ? { recordExtras: { ...result.recordExtras, boundsFallback: ids } } : {}),
  };
}
