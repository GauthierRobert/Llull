/**
 * The abort signal of the request being served, for the external programs several layers below it (the Python bridge, the DWG converter,
 * MTest): they end with the caller without every layer in between carrying a signal. A job shared by several callers must not read it.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

const current = new AsyncLocalStorage<AbortSignal>();

/** Runs `body` as the work of a request that `signal` ends. */
export function underRequestSignal<T>(signal: AbortSignal | undefined, body: () => T): T {
  return signal === undefined ? body() : current.run(signal, body);
}

/** The signal to hand to a program started for this request only (a `ProcessSpec` fragment); empty outside a request. */
export function endsWithRequest(): { readonly signal?: AbortSignal } {
  const signal = current.getStore();
  return signal === undefined ? {} : { signal };
}
