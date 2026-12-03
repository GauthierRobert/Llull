/**
 * Server-sent events plumbing shared by `GET /live` and `GET /viewport/stream`: the response headers, a keepalive comment, the
 * slow-consumer guard on every write and the cleanup when the client goes.
 */

import type { Request, Response } from 'express';

const KEEPALIVE_MS = 25_000;
/** A stream whose unsent buffer exceeds this is dropped (a /live client resyncs via `/live/snapshot`). */
const MAX_SSE_BACKLOG_BYTES = 8 * 1024 * 1024;

/** One named event, serialized once (a broadcast shares the string between subscribers). @failure unserializable payload -> throws */
export function sseFrame(eventType: string, payload: unknown): string {
  return `event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`;
}

/**
 * Size of the largest frame above the cap still being flushed on a stream, until it drains: one large event (the opening snapshot of an
 * 80 MB document) is not a slow consumer, so the next small event must not drop the stream (it reconnected forever, the window never loaded).
 */
const largeFrameAllowance = new WeakMap<Response, number>();

/**
 * Write an already-serialized frame (or comment).
 * @invariant the backlog allowed is MAX_SSE_BACKLOG_BYTES plus the largest frame above it written since the stream last drained
 * @failure dead connection, or a backlog above that bound (the stream is destroyed) -> false
 */
export function writeSseFrame(res: Response, frame: string): boolean {
  try {
    if (res.writableLength > MAX_SSE_BACKLOG_BYTES + (largeFrameAllowance.get(res) ?? 0)) {
      res.destroy();
      return false;
    }
    if (frame.length > MAX_SSE_BACKLOG_BYTES) {
      if (!largeFrameAllowance.has(res)) res.once('drain', () => largeFrameAllowance.delete(res));
      largeFrameAllowance.set(res, Math.max(frame.length, largeFrameAllowance.get(res) ?? 0));
    }
    res.write(frame);
    return true;
  } catch {
    return false;
  }
}

/** `writeSseFrame` of one named event. @failure unserializable payload, dead or too slow connection -> false */
export function writeSseEvent(res: Response, eventType: string, payload: unknown): boolean {
  try {
    return writeSseFrame(res, sseFrame(eventType, payload));
  } catch {
    return false;
  }
}

/**
 * Open `res` as an event stream: SSE headers, a `:keepalive` comment every 25 s (through the backlog guard), and `onClose` once when the
 * client goes; the timer then stops and the response ends.
 */
export function openSseStream(req: Request, res: Response, onClose: () => void): void {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  const keepalive = setInterval(() => writeSseFrame(res, ':keepalive\n\n'), KEEPALIVE_MS);
  req.on('close', () => {
    clearInterval(keepalive);
    onClose();
    res.end();
  });
}
