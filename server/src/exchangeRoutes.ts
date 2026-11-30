/**
 * POST /exchange `{ name, params }` — the exchange tools (export_step, import_step, import_dwg,
 * import_code) for REST callers: the `llull` CLI with `--app` / `--server` (`liveExchange.ts`).
 * Answers the command bus shape plus `changed`.
 */

import { Router, type RequestHandler } from 'express';
import { errorMessage } from '@lib/errorMessage';
import { isRecord } from '@lib/isRecord';
import { createExchangeProgress } from './exchangeProgress';
import { runLiveExchangeTool } from './liveExchange';
import { PYTHON_BUSY_MESSAGE, type ExchangeOptions } from './pythonExchange';
import { guardMutation } from './security';

export function buildExchangeRouter(restLimiter: RequestHandler, exchange: ExchangeOptions): Router {
  const router = Router();
  router.post('/exchange', restLimiter, guardMutation(), (req, res) => {
    const body = req.body as unknown;
    const name = isRecord(body) ? body['name'] : undefined;
    if (typeof name !== 'string' || name.length === 0) {
      res.status(400).json({ error: 'Request body must be an object with a "name" field.' });
      return;
    }
    const source = isRecord(body) && body['client'] === 'cli' ? 'cli' : 'rest';
    // A client that goes away (Ctrl-C of `llull --app`) cancels its own wait: a native transport kills its job unless another caller waits for it.
    const cancel = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) cancel.abort();
    });
    const progress = createExchangeProgress(name);
    runLiveExchangeTool(name, isRecord(body) ? body['params'] : undefined, exchange, source, cancel.signal, progress.onJobEvent)
      .then((outcome) => {
        progress.settle();
        if (outcome === null) {
          res.status(404).json({ error: `"${name}" is not an exchange tool; use POST /command.` });
          return;
        }
        res.status(outcome.isError && outcome.summary.includes(PYTHON_BUSY_MESSAGE) ? 503 : 200).json(outcome);
      })
      .catch((error: unknown) => {
        progress.settle();
        res.status(500).json({ error: errorMessage(error) });
      });
  });
  return router;
}
