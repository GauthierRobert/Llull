/**
 * The live document over REST + SSE (protocol: `@protocol/liveSync`).
 *   GET  /live           SSE: `snapshot` on connect / undo / redo; `command` per mutation; `progress` while a command waits for a native job (not a document change).
 *                        guardRead: Bearer, or a single-use `?ticket=` (EventSource cannot set headers).
 *   POST /live/ticket    `{ ticket, expiresInMs }`: 30 s single-use ticket (header auth only)
 *   GET  /live/snapshot  `{ seq, stateHash, document }` for resync after a gap or hash mismatch
 *   POST /command        `{ name, params?, commandId?, coalesce? }` (`coalesce`: fold into the previous undo step); a repeated `commandId` is idempotent. Answers JSON when the command is done; the event loop stays
 *                        free while a native mesh job runs (TECHNICAL_SPEC 13.8). With `Accept: application/x-ndjson` it streams one `{ type: 'progress', ... }`
 *                        line per job report (and a heartbeat when the job is silent) and ends with `{ type: 'result', result }`. Closing the connection cancels the command.
 *   POST /undo, /redo    "Nothing to undo/redo." is a normal result, not an error
 */

import { Router, type Request, type RequestHandler } from 'express';
import { isRecord } from '@lib/isRecord';
import { applyCommandAsync, undo, redo } from '../live/commandBus';
import {
  getLiveDoc,
  publishLiveProgress,
  subscribeLive,
  getLiveSnapshot,
  liveSubscriberCount,
  MAX_LIVE_SUBSCRIBERS,
  liveMaxPerClient,
} from '../live/liveDocument';
import { guardMutation, guardRead, isLocalPeer } from './security';
import { redactLicensedOutcome } from '@protocol/index';
import { TICKET_TTL_MS, issueTicket } from './tickets';
import { openSseStream } from './sseStream';
import { requestSource } from './requestSource';

let requestCounter = 0;
const NDJSON = 'application/x-ndjson';

const ndjsonLine = (value: unknown): string => JSON.stringify(value) + '\n';

/** Per-client key for the /live stream cap: the TCP peer (the bind is loopback-only, LC1: no proxy relays clients). */
const liveClientKey = (req: Request): string => req.ip ?? req.socket.remoteAddress ?? 'unknown';

export function buildLiveRouter(restLimiter: RequestHandler): Router {
  const router = Router();
  const streamsPerClient = new Map<string, number>();
  const mutationGuard = guardMutation();
  const readGuard = guardRead();

  router.get('/live', restLimiter, readGuard, (req, res) => {
    if (liveSubscriberCount() >= MAX_LIVE_SUBSCRIBERS) return void res.status(503).json({ error: 'Too many live subscribers.' });
    const client = liveClientKey(req);
    const open = streamsPerClient.get(client) ?? 0;
    if (open >= liveMaxPerClient()) return void res.status(429).json({ error: 'Too many live streams from this client.' });
    streamsPerClient.set(client, open + 1);
    let unsubscribe = (): void => undefined;
    openSseStream(req, res, () => {
      const remaining = (streamsPerClient.get(client) ?? 1) - 1;
      if (remaining > 0) streamsPerClient.set(client, remaining);
      else streamsPerClient.delete(client);
      unsubscribe();
    });
    unsubscribe = subscribeLive(res);
  });

  router.post('/live/ticket', restLimiter, mutationGuard, (req, res) => {
    const ticket = issueTicket(req.ip ?? req.socket.remoteAddress ?? 'unknown');
    if (ticket === null) return void res.status(503).json({ error: 'Too many outstanding tickets.' });
    res.status(200).json({ ticket, expiresInMs: TICKET_TTL_MS });
  });

  router.get('/live/snapshot', restLimiter, readGuard, (_req, res) => void res.status(200).json(getLiveSnapshot()));

  router.post('/command', restLimiter, mutationGuard, (req, res) => {
    const body = req.body as unknown;
    if (!isRecord(body) || !('name' in body))
      return void res.status(400).json({ error: 'Request body must be an object with a "name" field.' });
    const { name, params, commandId } = body;
    if (typeof name !== 'string' || name.length === 0) return void res.status(400).json({ error: '"name" must be a non-empty string.' });
    if (commandId !== undefined && (typeof commandId !== 'string' || commandId.length === 0)) {
      return void res.status(400).json({ error: '"commandId" must be a non-empty string when present.' });
    }
    const streaming = String(req.headers['accept'] ?? '').includes(NDJSON);
    const cancel = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) cancel.abort();
    });
    if (streaming) {
      res.status(200);
      res.setHeader('Content-Type', NDJSON);
      res.setHeader('Cache-Control', 'no-cache');
      res.flushHeaders();
    }
    // a command that waits for a native job tells the live subscribers (a `progress` event, never a document change) and says so when it settles
    let reported = false;
    const who = { command: name, jobId: commandId ?? `req-${(requestCounter += 1)}`, ...(commandId !== undefined ? { commandId } : {}) };
    const settle = (): void => {
      if (reported) publishLiveProgress({ ...who, state: 'ended' });
    };
    applyCommandAsync(name, params ?? {}, {
      ...(commandId !== undefined ? { commandId } : {}),
      ...(body.coalesce === true ? { coalesce: true } : {}),
      source: requestSource(body),
      signal: cancel.signal,
      onProgress: (event) => {
        reported = true;
        publishLiveProgress({
          ...who,
          state: 'running',
          op: event.op,
          stage: event.stage,
          message: event.message,
          fraction: event.fraction,
          elapsedMs: event.elapsedMs,
          etaMs: event.etaMs,
          heartbeat: event.heartbeat,
        });
        if (streaming) res.write(ndjsonLine({ type: 'progress', ...event }));
      },
    })
      .then((applied) => {
        settle();
        const answer = isLocalPeer(req) ? applied : redactLicensedOutcome(getLiveDoc(), name, params, applied);
        if (streaming) res.end(ndjsonLine({ type: 'result', result: answer }));
        else res.status(200).json(answer);
      })
      .catch((error: unknown) => {
        settle();
        const message = `Command ${name} failed: ${error instanceof Error ? error.message : String(error)}`;
        if (streaming) res.end(ndjsonLine({ type: 'result', result: { summary: message, affected: [], isError: true, changed: false } }));
        else res.status(500).json({ error: message });
      });
  });

  router.post('/undo', restLimiter, mutationGuard, (_req, res) => void res.status(200).json(undo()));
  router.post('/redo', restLimiter, mutationGuard, (_req, res) => void res.status(200).json(redo()));

  return router;
}
