/**
 * The host-tool runner: the exchange tools (export_step, import_step, import_dwg, import_code), the FE and library tools (`@protocol`) and
 * the native transports, with the host's ports. Every handler answers the command-bus shape `{ summary, affected, isError, data?, error? }`;
 * this adds `changed`. REST (`POST /exchange`) and the CLI (`--doc`) call it.
 */

import { applyExchangeToolCall, type ExchangeCommandResult, type ExchangeDeps } from '@protocol/exchangeTools';
import type { CadDocument } from '@core/model/types';
import type { CommandOutcome } from '@protocol/restProtocol';
import type { ExchangeOptions } from './pythonExchange';
import { runNativeTool } from '../native/tools';
import type { JobEvent } from '../native/jobEvent';
import { serverContext } from '../host/serverContext';

/** The dependencies of the exchange tools: the configured ports + the host document. */
function exchangeDepsOf(exchange: ExchangeOptions, host: ExchangeHost): ExchangeDeps {
  return {
    port: exchange.port,
    files: exchange.files ?? null,
    dwg: exchange.dwg ?? null,
    fea: exchange.fea ?? null,
    libraries: exchange.libraries ?? null,
    getDoc: host.getDoc,
    applyCommand: host.applyCommand,
    ...(host.signal !== undefined ? { signal: host.signal } : {}),
    ...(host.onProgress !== undefined ? { onProgress: host.onProgress } : {}),
    ...(host.onJobEvent !== undefined ? { onJobEvent: host.onJobEvent } : {}),
    allowCodeExecution: exchange.allowCodeExecution,
    context: () => serverContext(),
  };
}

export interface ExchangeHost {
  readonly getDoc: () => CadDocument;
  /** Runs a registry command on the host's document (command bus, or a local tracked document). */
  readonly applyCommand: (name: string, params: unknown) => ExchangeCommandResult;
  /** One line per solver iteration of a native job (the CLI's `--progress`); absent on the server. */
  readonly onProgress?: (line: string) => void;
  /** The same reports as structured events: `POST /exchange` publishes them to the live subscribers (`exchangeProgress.ts`). */
  readonly onJobEvent?: (event: JobEvent) => void;
  /** The caller's cancellation (CLI Ctrl-C, a closed REST request): long native transports (cfd_solve, cfd queries) stop waiting on it. */
  readonly signal?: AbortSignal;
}

/**
 * Run an exchange tool and answer the command-bus shape plus `changed` (the host document was
 * replaced). null = `name` is not an exchange tool. The one wiring of ports + host for REST and CLI:
 * the native transports (fatigue_field, fea_map_field, fea_render, topology_solve: `native/tools.ts`) run here too,
 * so a local `--doc`, `--app` and `--server` (`POST /exchange`) reach the same handlers.
 */
export async function runExchangeTool(
  name: string,
  params: unknown,
  exchange: ExchangeOptions,
  host: ExchangeHost,
): Promise<CommandOutcome | null> {
  const native = await runNativeTool(name, params, host);
  if (native !== null) return native;
  const before = host.getDoc();
  const result = await applyExchangeToolCall(name, params, exchangeDepsOf(exchange, host));
  if (result === null) return null;
  return { ...result, changed: host.getDoc() !== before };
}
