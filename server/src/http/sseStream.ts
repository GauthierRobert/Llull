/**
 * The HTTP side of the event streams shared by `GET /live` and `GET /viewport/stream`: the response headers, a keepalive comment (through the
 * backlog guard of `../live/sseFrames.ts`) and the cleanup when the client goes.
 */

import type { Request, Response } from 'express';
import { writeSseFrame } from '../live/sseFrames';

const KEEPALIVE_MS = 25_000;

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
