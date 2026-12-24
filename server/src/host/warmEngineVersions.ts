/**
 * Asks each engine its version once, off the event loop, when the backend starts. Commands are synchronous, so the first one that records an
 * engine version would otherwise start the program and hold every other request until it answered.
 */

import { errorMessage } from '@lib/errorMessage';
import { warmCalculixIdentity } from '../fea/solverIdentity';
import { createComputeRunner } from '../native/computeJob';

/** Never rejects: an engine that is absent or silent is probed again by the command that needs it. */
export async function warmEngineVersions(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const outcomes = await Promise.allSettled([createComputeRunner(env).version(), warmCalculixIdentity(env)]);
  for (const outcome of outcomes)
    if (outcome.status === 'rejected') console.warn(`[llull-server] engine version probe failed: ${errorMessage(outcome.reason)}`);
}
