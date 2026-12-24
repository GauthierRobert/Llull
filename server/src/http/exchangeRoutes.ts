/**
 * POST /exchange `{ name, params }` — the host tools (exchange, FE, library, native transports) for REST callers: the `llull` CLI with
 * `--app` / `--server` (`liveExchange.ts`). Answers the command bus shape plus `changed`. With `Accept: application/x-ndjson` it streams like
 * `POST /command`: one `{ type: 'progress', ... }` line per job report, a heartbeat line every HEARTBEAT_MS while the tool is silent (a long
 * solve is never mistaken for a dead server), and `{ type: 'result', result }` at the end. Closing the connection cancels the call: a native
 * transport kills its job unless another caller waits for it.
 */

import { Router, type RequestHandler } from 'express';
import { errorMessage } from '@lib/errorMessage';
import { isRecord } from '@lib/isRecord';
import { createExchangeProgress } from '../live/exchangeProgress';
import { publishLiveProgress } from '../live/liveDocument';
import type { LiveProgressReport } from '@protocol/liveSync';
import { runLiveExchangeTool } from '../live/liveExchange';
import { PYTHON_BUSY_MESSAGE, type ExchangeOptions } from '../exchange/pythonExchange';
import { guardMutation } from './security';
import { requestSource } from './requestSource';

const NDJSON = 'application/x-ndjson';
/** A silent tool (a CalculiX solve, a STEP read) still writes a line this often, so the client's idle timeout only fires on a dead server. */
const HEARTBEAT_MS = 10_000;

const ndjsonLine = (value: unknown): string => JSON.stringify(value) + '\n';

/** The streamed form of a live progress report: what `formatStreamedProgress` (CLI `--progress`) reads. */
function progressLine(report: LiveProgressReport): string {
  return ndjsonLine({ type: 'progress', ...report });
}

export function buildExchangeRouter(restLimiter: RequestHandler, exchange: ExchangeOptions, heartbeatMs = HEARTBEAT_MS): Router {
  const router = Router();
  router.post('/exchange', restLimiter, guardMutation(), (req, res) => {
    const body = req.body as unknown;
    const name = isRecord(body) ? body['name'] : undefined;
    if (typeof name !== 'string' || name.length === 0) {
      res.status(400).json({ error: 'Request body must be an object with a "name" field.' });
      return;
    }
    const source = requestSource(body);
    // A client that goes away (Ctrl-C of `llull --app`) cancels its own wait: a native transport kills its job unless another caller waits for it.
    const cancel = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) cancel.abort();
    });
    const streaming = String(req.headers['accept'] ?? '').includes(NDJSON);
    const startedAt = Date.now();
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    if (streaming) {
      res.status(200);
      res.setHeader('Content-Type', NDJSON);
      res.setHeader('Cache-Control', 'no-cache');
      res.flushHeaders();
      heartbeat = setInterval(() => {
        res.write(ndjsonLine({ type: 'progress', op: name, message: 'running', elapsedMs: Date.now() - startedAt, heartbeat: true }));
      }, heartbeatMs);
    }
    const progress = createExchangeProgress(name, (report) => {
      publishLiveProgress(report);
      if (streaming && report.state === 'running') res.write(progressLine(report));
    });
    const done = (status: number, answer: unknown): void => {
      clearInterval(heartbeat);
      progress.settle();
      if (streaming) res.end(ndjsonLine({ type: 'result', result: answer }));
      else res.status(status).json(answer);
    };
    runLiveExchangeTool(name, isRecord(body) ? body['params'] : undefined, exchange, source, cancel.signal, progress.onJobEvent)
      .then((outcome) => {
        if (outcome === null) {
          const summary = `"${name}" is not an exchange tool; use POST /command.`;
          return done(404, streaming ? { summary, affected: [], isError: true, changed: false } : { error: summary });
        }
        done(outcome.isError && outcome.summary.includes(PYTHON_BUSY_MESSAGE) ? 503 : 200, outcome);
      })
      .catch((error: unknown) => {
        const message = errorMessage(error);
        done(500, streaming ? { summary: `${name} failed: ${message}`, affected: [], isError: true, changed: false } : { error: message });
      });
  });
  return router;
}
