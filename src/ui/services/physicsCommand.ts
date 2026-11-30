// A read-only physics command (simulate_motion, run_flight, check_prototype, …) for the panels. Connected, it runs on the backend (MuJoCo
// under Node). Disconnected, it runs in the in-page physics worker (physicsRun.ts): the page itself cannot load the engine under the app's CSP,
// a dedicated worker can.

import { useStore } from '@ui/store';
import { runPhysicsQuery } from '@ui/services/physicsRun';
import { postCommand, ServerCommandError } from '@ui/store/serverCommands';

export interface PhysicsCommandRun {
  readonly summary: string;
  readonly data: unknown;
}

export async function runOnBackend(command: string, params: Record<string, unknown>): Promise<PhysicsCommandRun> {
  try {
    const response = await postCommand(command, params);
    return { summary: response.summary, data: response.data };
  } catch (error: unknown) {
    const reason = error instanceof ServerCommandError ? error.message : String(error);
    return { summary: `${command} failed on the server: ${reason}`, data: undefined };
  }
}

/** @param onStatus progress line while the in-page engine loads (disconnected only) */
export function runPhysicsCommand(
  command: string,
  params: Record<string, unknown>,
  onStatus?: (status: string) => void,
): Promise<PhysicsCommandRun> {
  if (useStore.getState().liveStatus === 'connected') return runOnBackend(command, params);
  return runPhysicsQuery(command, params, onStatus);
}
