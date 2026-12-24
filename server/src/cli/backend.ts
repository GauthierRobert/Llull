/** Where the CLI runs a command: a local document file (in-process registry) or a server's command bus. */
import fs from 'fs';
import path from 'path';
import type { CadDocument } from '@core/model/types';
import { failedOutcome } from '@protocol/commandOutcome';
import { parseCommandResponse, type CommandOutcome } from '@protocol/restProtocol';
import { errorMessage } from '@lib/errorMessage';
import type { StepObserver } from './progress';
import type { ExchangeOptions } from '../exchange/pythonExchange';
import { runLocalExchange } from './exchange';
import { requestCommandStream, requestJson, type FetchLike } from '../client/restClient';
import { deferralCount } from '@core/geometry/mesh/engine';
import type { PlanStepEvent } from '@core/commands/types';
import { runHostCommand, runHostCommandResolved } from '../host/hostRun';
import { formatJobProgress, formatStreamedProgress } from './progress';
import { type FileStamp, readDocumentFile, SaveConflictError, stampOf, writeDocumentFile } from '../persistence/documentFile';
import { acquireDocumentLock, DocumentLockedError } from '../persistence/documentLock';
import { renameWithRetry } from '../persistence/writeFileAtomic';

export interface CliBackend {
  readonly target: string; // document path or server URL
  run(name: string, params: unknown): Promise<CommandOutcome>;
  exchange(name: string, params: unknown): Promise<CommandOutcome>; // export_step, import_step, import_dwg, import_code
  /** Local: swap with the `.bak` copy (one level); server: `POST /undo` / `/redo`. */
  undo(): Promise<CommandOutcome>;
  redo(): Promise<CommandOutcome>;
}

/** A refusal the host decided (lock, conflict): a failed outcome with a machine-readable code, nothing written. */
function refusedOutcome(code: string, summary: string, documentPath: string, remediation: string): CommandOutcome {
  return { summary, affected: [], isError: true, changed: false, error: { code, ids: [], paths: [documentPath], remediation } };
}

const LOCKED_REMEDIATION = 'Use --app for the open document, or retry when the other writer is done.';

interface LocalOptions {
  readonly dryRun: boolean;
  /** Save even though the file changed on disk since it was loaded (--force-overwrite). */
  readonly forceOverwrite?: boolean;
  readonly observer?: StepObserver; // build_project progress, per-step timing, `--timeout`
  readonly exchangeOptions: () => ExchangeOptions; // created on first use
  /** Ctrl-C: cancels the command in flight (its native mesh jobs are killed, nothing is saved). */
  readonly signal?: AbortSignal;
  readonly armInterrupt?: () => () => void;
}

/**
 * `onStep` of a plan that runs again after each native mesh job (TECHNICAL_SPEC 13.8): a step is reported once, as it ended in the run that stands.
 * Events of steps already reported are dropped, and so is everything a run reports after it asked for a job (the step that asked ended deferred, not
 * failed, and the steps after it work on a placeholder). A run begins at ordinal 1.
 */
function onceOnly(onStep: (event: PlanStepEvent) => void): (event: PlanStepEvent) => void {
  let ended = 0;
  let started = 0;
  let baseline = deferralCount();
  return (event) => {
    if (event.phase === 'start' && event.ordinal === 1) baseline = deferralCount();
    if (deferralCount() !== baseline) return;
    if (event.phase === 'start') {
      if (event.ordinal <= started) return;
      started = event.ordinal;
      return onStep(event);
    }
    if (event.ordinal <= ended) return;
    ended = event.ordinal;
    onStep(event);
  };
}

/** Offline backend: load, `execute`, save when the document changed. */
export function createLocalBackend(docPath: string, options: LocalOptions): CliBackend {
  let doc: CadDocument | null = null;
  let loadedStamp: FileStamp | null = null; // the file as this process loaded / last saved it (DSF_SAVE_CONFLICT)
  const currentDoc = (): CadDocument => {
    if (doc === null) {
      loadedStamp = stampOf(docPath); // before the read: a change in between is caught at save time
      doc = readDocumentFile(docPath);
    }
    return doc;
  };
  /**
   * The write path of every local save (A-09): the lock next to the file (DSF_DOC_LOCKED; a dead holder's lock is taken over and
   * reported as DSF_LOCK_STALE), then the on-disk check against what was loaded (DSF_SAVE_CONFLICT unless --force-overwrite).
   */
  const saveGuarded = (document: CadDocument): { refusal: CommandOutcome } | { note: string | null } => {
    try {
      const lock = acquireDocumentLock(docPath, 'cli'); // held for the write only: a CLI call is one load-modify-save
      try {
        loadedStamp = writeDocumentFile(docPath, document, options.forceOverwrite === true ? undefined : { stamp: loadedStamp });
      } finally {
        lock.release();
      }
      const notes = [
        lock.tookOver === null ? null : `DSF_LOCK_STALE: took over the lock left by pid ${lock.tookOver.pid} (no longer running).`,
        lock.warning === null
          ? null
          : `${lock.warning}: this folder takes no lock file; ${path.basename(docPath)} was written without one.`,
      ].filter((note): note is string => note !== null);
      return { note: notes.length === 0 ? null : notes.join(' ') };
    } catch (error) {
      if (error instanceof DocumentLockedError) return { refusal: refusedOutcome(error.code, error.message, docPath, LOCKED_REMEDIATION) };
      if (error instanceof SaveConflictError)
        return { refusal: refusedOutcome(error.code, error.message, docPath, 'Reload the file, or pass --force-overwrite to replace it.') };
      throw error;
    }
  };
  const finished = (document: CadDocument, outcome: CommandOutcome): CommandOutcome => {
    let result = outcome;
    if (outcome.changed && !options.dryRun) {
      const saved = saveGuarded(document);
      if ('refusal' in saved) return saved.refusal; // nothing written: the in-memory document is not adopted
      if (saved.note !== null) result = { ...outcome, summary: `${outcome.summary} ${saved.note}` };
    }
    doc = document;
    return result.data !== undefined ? { ...result, data: options.observer?.withDurations(result.data) ?? result.data } : result;
  };
  /** The host's fixed commands (exchange follow-ups): synchronous, never a native mesh job. */
  const runFixed = (name: string, params: unknown): CommandOutcome => {
    try {
      const { document, outcome } = runHostCommand(currentDoc(), name, params, { source: 'cli' });
      return finished(document, outcome);
    } catch (error) {
      return failedOutcome(name, error);
    }
  };
  /** Any command; a native mesh job is awaited with progress lines (`--progress`) and Ctrl-C cancels it. */
  const runResolved = async (name: string, params: unknown): Promise<CommandOutcome> => {
    let disarm: (() => void) | undefined;
    try {
      const { document, outcome } = await runHostCommandResolved(currentDoc, name, params, {
        source: 'cli',
        ...(options.observer !== undefined ? { onStep: onceOnly(options.observer.onStep) } : {}),
        onProgress: (event) => options.observer?.note(formatJobProgress(event)),
        // Ctrl-C is heard only while a job is awaited: a synchronous run blocks the loop, and there the OS default must still end the process
        onWaitStart: () => {
          disarm = options.armInterrupt?.();
        },
        onWaitEnd: () => {
          disarm?.();
          disarm = undefined;
        },
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      });
      return finished(document, outcome);
    } catch (error) {
      return failedOutcome(name, error);
    } finally {
      disarm?.();
    }
  };
  const swapWithBackup = (label: string): Promise<CommandOutcome> => {
    const backup = `${docPath}.bak`;
    if (!fs.existsSync(backup)) {
      return Promise.resolve({
        summary: `Nothing to ${label}: no ${path.basename(backup)} next to the document.`,
        affected: [],
        isError: false,
        changed: false,
      });
    }
    if (!options.dryRun) {
      let lock: ReturnType<typeof acquireDocumentLock>;
      try {
        lock = acquireDocumentLock(docPath, 'cli');
      } catch (error) {
        if (error instanceof DocumentLockedError)
          return Promise.resolve(refusedOutcome(error.code, error.message, docPath, LOCKED_REMEDIATION));
        throw error;
      }
      try {
        // Park the current file first: a crash at any point leaves both versions on disk.
        const parked = `${docPath}.${process.pid}.swap`;
        const hasCurrent = fs.existsSync(docPath);
        if (hasCurrent) fs.copyFileSync(docPath, parked);
        renameWithRetry(backup, docPath);
        if (hasCurrent) renameWithRetry(parked, backup);
      } finally {
        lock.release();
      }
      doc = null; // the file is another version now: the next load re-reads it and its stamp
    }
    return Promise.resolve({
      summary: `${label}: swapped ${docPath} with its previous version (${path.basename(backup)}).`,
      affected: [],
      isError: false,
      changed: !options.dryRun,
    });
  };
  return {
    target: docPath,
    run: runResolved,
    exchange: (name, params) =>
      runLocalExchange(name, params, {
        options: options.exchangeOptions(),
        getDoc: currentDoc,
        runCommand: runFixed,
        ...(options.observer !== undefined ? { onProgress: options.observer.note } : {}),
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      }),
    undo: () => swapWithBackup('undo'),
    redo: () => swapWithBackup('redo'),
  };
}

const REMOTE_TIMEOUT_MS = 120_000; // a server that never answers must not hang the CLI
/**
 * Longest silence of a `POST /exchange` stream before the CLI gives up. The server writes a heartbeat every 10 s, but a host tool that calls the
 * exact kernel synchronously (STEP import / export: LLULL_OCC_EXCHANGE_TIMEOUT_MS, default 20 min) holds the backend's event loop for that
 * long, so the window covers that deadline plus a margin. A tool's own `timeoutS` (cfd_solve, fea_solve) never ends the wait: only silence does.
 */
const EXCHANGE_IDLE_TIMEOUT_MS = 25 * 60_000;

interface RemoteOptions {
  readonly token: string | undefined;
  readonly timeoutSeconds?: number; // `--timeout`, per call
  readonly fetchImpl?: FetchLike;
  /** Lines of a native mesh job the server runs (`--progress`). */
  readonly onJobProgress?: (line: string) => void;
  /** Ctrl-C: the connection closes, the server cancels the command. */
  readonly signal?: AbortSignal;
  readonly armInterrupt?: () => () => void;
}

/** `fetch failed` hides why: the cause (ECONNREFUSED, ECONNRESET, "other side closed") tells a stopped server from a dropped connection. */
function reachFailure(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  if (!(cause instanceof Error)) return errorMessage(error);
  const code = (cause as NodeJS.ErrnoException).code;
  return `${errorMessage(error)} (${code === undefined ? cause.message : `${code}: ${cause.message}`})`;
}

const CLOSED_CONNECTION =
  'Closing the connection asked the server to cancel the call: a native job is stopped and nothing is applied unless it had already ' +
  'committed (a tool that cannot be stopped, such as import_code, runs to its end but its change is not applied).';
const CHECK_DOCUMENT = 'Check the document with `llull exec describe_scene --app` (or --server URL), or GET /live/snapshot.';

/** Why the CLI stopped waiting: `--timeout` ran out, or the server sent nothing (no result, progress line or heartbeat) for `ms`. */
function timedOutSummary(base: string, ms: number, explicit: boolean): string {
  const waited = `Timed out after ${ms / 1000}s waiting for the llull server at ${base}`;
  return explicit
    ? `${waited} (--timeout). ${CLOSED_CONNECTION} Give a longer --timeout <seconds> for a long solve. ${CHECK_DOCUMENT}`
    : `${waited}: no result, progress line or heartbeat came. ${CLOSED_CONNECTION} A server busy with one long synchronous call sends ` +
        `nothing meanwhile: add --timeout <seconds> to wait longer. ${CHECK_DOCUMENT}`;
}

export function createRemoteBackend(serverUrl: string, options: RemoteOptions): CliBackend {
  const base = serverUrl.replace(/\/+$/, '');
  const timeoutMs = options.timeoutSeconds !== undefined ? options.timeoutSeconds * 1000 : REMOTE_TIMEOUT_MS;
  const answer = async (
    send: () => Promise<{ readonly body: unknown; readonly status: number }>,
    waitedMs: number = timeoutMs,
  ): Promise<CommandOutcome> => {
    try {
      const reply = await send();
      return parseCommandResponse(reply.body, reply.status);
    } catch (error) {
      if (options.signal?.aborted === true)
        return {
          summary: `llull: cancelled (Ctrl-C). ${CLOSED_CONNECTION} ${CHECK_DOCUMENT}`,
          affected: [],
          isError: true,
          changed: false,
        };
      const summary =
        error instanceof Error && error.name === 'TimeoutError'
          ? timedOutSummary(base, waitedMs, options.timeoutSeconds !== undefined)
          : `Cannot reach the llull server at ${base}: ${reachFailure(error)} (start it with npm --prefix server run dev, or drop --server to work on a local file).`;
      return { summary, affected: [], isError: true, changed: false };
    }
  };
  const post = (route: string, body: unknown): Promise<CommandOutcome> =>
    answer(() => requestJson(`${base}${route}`, { body, token: options.token, timeoutMs, fetchImpl: options.fetchImpl }));
  /**
   * `POST /command` or `/exchange` read as a stream: the server reports a native job as it runs (and heartbeats while it is silent), and
   * answers when the call is done. `idleMs` = the longest silence; `--timeout` also bounds the whole call.
   */
  const postStream = async (route: '/command' | '/exchange', body: unknown, idleMs: number): Promise<CommandOutcome> => {
    const disarm = options.armInterrupt?.();
    try {
      return await answer(
        () =>
          requestCommandStream(`${base}${route}`, {
            body,
            token: options.token,
            idleTimeoutMs: idleMs,
            totalTimeoutMs: options.timeoutSeconds !== undefined ? timeoutMs : undefined,
            signal: options.signal,
            fetchImpl: options.fetchImpl,
            onProgress: (event) => options.onJobProgress?.(formatStreamedProgress(event)),
          }),
        idleMs,
      );
    } finally {
      disarm?.();
    }
  };
  return {
    target: base,
    run: (name, params) => postStream('/command', { name, params, client: 'cli' }, timeoutMs),
    exchange: (name, params) =>
      postStream('/exchange', { name, params, client: 'cli' }, options.timeoutSeconds !== undefined ? timeoutMs : EXCHANGE_IDLE_TIMEOUT_MS),
    undo: () => post('/undo', {}),
    redo: () => post('/redo', {}),
  };
}
