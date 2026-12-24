// Fetch helpers of the server command bus. The new document arrives over the /live SSE stream, never in the
// response body (L1). Network failure / non-ok status → ServerCommandError (local fallback: onlineMode.ts).

import { SERVER_BASE, serverAuthHeaders } from '@ui/serverConfig';
import { errorMessage } from '@lib/errorMessage';
import type { Capabilities } from '@protocol/capabilities';
import type { LiveSnapshotEvent } from '@protocol/liveSync';
import type { CommandResponseBody } from '@protocol/restProtocol';

/** POST /command, /undo, /redo body (`@protocol/restProtocol`); older servers omit `changed`. */
export type ServerCommandResponse = Omit<CommandResponseBody, 'changed'> & { changed?: boolean };

export class ServerCommandError extends Error {
  /** 'network' = fetch failed (server unreachable); 'http' = server answered non-2xx. */
  readonly kind: 'network' | 'http';
  readonly status: number | undefined;

  constructor(message: string, kind: 'network' | 'http' = 'network', status?: number) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.name = 'ServerCommandError';
  }
}

/** GET `path`, or POST `postBody` as JSON. */
async function request<Body>(path: string, postBody?: unknown, signal?: AbortSignal): Promise<Body> {
  let response: Response;
  try {
    response = await fetch(
      `${SERVER_BASE}${path}`,
      postBody === undefined
        ? { headers: serverAuthHeaders() }
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...serverAuthHeaders() },
            body: JSON.stringify(postBody),
            ...(signal === undefined ? {} : { signal }),
          },
    );
  } catch (cause) {
    throw new ServerCommandError(`Network error: ${errorMessage(cause)}`);
  }
  if (!response.ok) {
    throw new ServerCommandError(`Server responded with HTTP ${response.status} for ${path}`, 'http', response.status);
  }
  return response.json() as Promise<Body>;
}

/** Which engines this machine can run. @throws ServerCommandError */
export const fetchCapabilities = (): Promise<Capabilities> => request('/capabilities');

/** `commandId` makes it idempotent server-side; `coalesce` folds the change into the previous undo step. @throws ServerCommandError (as do undo / redo / snapshot) */
export function postCommand(
  name: string,
  params: unknown,
  commandId?: string,
  signal?: AbortSignal,
  coalesce = false,
): Promise<ServerCommandResponse> {
  const body = { name, params, ...(commandId === undefined ? {} : { commandId }), ...(coalesce ? { coalesce: true } : {}) };
  return request('/command', body, signal);
}

/** Host tool over POST /exchange (`topology_solve`, exchange tools): not a document command, so not in the command log. */
export function postExchange(name: string, params: unknown): Promise<ServerCommandResponse> {
  return request('/exchange', { name, params });
}

export function postUndo(): Promise<ServerCommandResponse> {
  return request('/undo', {});
}

export function postRedo(): Promise<ServerCommandResponse> {
  return request('/redo', {});
}

/** The newest local crash report with its command log (SC-A4); rejects (404) when there is none. */
export function fetchLatestCrashReport(): Promise<unknown> {
  return request('/crashes/latest');
}

/** Server document with its log position (resync). */
export function fetchLiveSnapshot(): Promise<LiveSnapshotEvent> {
  return request('/live/snapshot');
}

/** One recovery slot as the backend lists it (`GET /recovery`). */
export interface RecoverySlotInfo {
  readonly id: string;
  readonly path: string | null;
  readonly kind: 'document' | 'offline';
  readonly label: string;
  readonly changedAt: string;
  readonly changeCount: number;
  /** The slot of the document that is open now. */
  readonly active: boolean;
}

export function fetchRecoverySlots(): Promise<{ slots: RecoverySlotInfo[] }> {
  return request('/recovery');
}

export function fetchRecoverySlot(id: string): Promise<{ meta: RecoverySlotInfo; json: string }> {
  return request(`/recovery/${encodeURIComponent(id)}`);
}

/**
 * `hold` / `release` (a document is about to replace the open one / the load failed), `adopt` (the open document is this restored slot),
 * `discard` (drop it) or `offline` (keep edits made while the backend was unreachable).
 */
export function postRecovery(action: 'hold' | 'release' | 'adopt' | 'discard' | 'offline', body: unknown): Promise<unknown> {
  return request(`/recovery/${action}`, body);
}
