// run_flight / flight_report for the Flight panel: read-only physics queries. Connected they run on the backend (MuJoCo under Node); else in
// the in-page physics worker (physicsRun.ts), the page itself cannot load the engine under the app's CSP.

import { useStore } from '@ui/store';
import { runPhysicsQuery } from '@ui/services/physicsRun';
import { postCommand, ServerCommandError } from '@ui/store/serverCommands';

export interface FlightQueryAnswer {
  readonly summary: string;
  readonly data: unknown;
}

async function onServer(command: string, params: Record<string, unknown>): Promise<FlightQueryAnswer> {
  try {
    const response = await postCommand(command, params);
    return { summary: response.summary, data: response.isError ? undefined : response.data };
  } catch (error: unknown) {
    const reason = error instanceof ServerCommandError ? error.message : String(error);
    return { summary: `${command} failed on the server: ${reason}`, data: undefined };
  }
}

/** @param onStatus progress line while the in-page engine loads (disconnected only) */
export function runFlightQuery(
  command: 'run_flight' | 'flight_report',
  params: Record<string, unknown>,
  onStatus?: (status: string) => void,
): Promise<FlightQueryAnswer> {
  if (useStore.getState().liveStatus === 'connected') return onServer(command, params);
  return runPhysicsQuery(command, params, onStatus);
}
