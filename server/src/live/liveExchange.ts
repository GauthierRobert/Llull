/**
 * Exchange tools (export_step, import_step, import_dwg, import_code) against the shared live
 * document for `POST /exchange` (the CLI with --app / --server): the same handlers the CLI runs
 * in-process, with every document change routed through the command bus (undo, live sync).
 */

import { underRequestSignal } from '../process/requestSignal';
import type { CommandOutcome } from '@protocol/restProtocol';
import { runExchangeTool, type ExchangeHost } from '../exchange/exchangeResult';
import { applyCommand } from './commandBus';
import type { JobEvent } from '../native/jobEvent';
import { getLiveDoc } from './liveDocument';
import type { ExchangeOptions } from '../exchange/pythonExchange';
import type { LiveCommandSource } from '@protocol/liveSync';

/** The live document + the command bus (undo, live sync events tagged with `source`). */
const liveHost = (
  source: LiveCommandSource,
  signal: AbortSignal | undefined,
  onJobEvent: ((event: JobEvent) => void) | undefined,
): ExchangeHost => ({
  getDoc: getLiveDoc,
  // the caller has left (closed request, Ctrl-C): a tool that finishes afterwards changes nothing, like a cancelled `POST /command`
  applyCommand: (commandName, commandParams) =>
    signal?.aborted === true
      ? { summary: `${commandName} was not applied: the caller cancelled the request.`, affected: [], isError: true }
      : applyCommand(commandName, commandParams, undefined, source),
  ...(signal !== undefined ? { signal } : {}),
  ...(onJobEvent !== undefined ? { onJobEvent } : {}),
});

/** Run an exchange tool against the live document, answered in the command-bus shape (REST `POST /exchange`). */
export function runLiveExchangeTool(
  name: string,
  params: unknown,
  exchange: ExchangeOptions,
  source: LiveCommandSource,
  signal?: AbortSignal,
  onJobEvent?: (event: JobEvent) => void,
): Promise<CommandOutcome | null> {
  return underRequestSignal(signal, () => runExchangeTool(name, params, exchange, liveHost(source, signal, onJobEvent)));
}
