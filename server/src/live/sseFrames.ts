/**
 * Server-sent event frames and the slow-consumer guard on every write, over any byte sink (an HTTP response satisfies `FrameSink`), so the live
 * document broadcasts without knowing the transport. The HTTP side of a stream is `../http/sseStream.ts`.
 */

/** What a stream must offer: the part of a Node writable / HTTP response the guard uses. */
export interface FrameSink {
  readonly writableLength: number;
  write(chunk: string): unknown;
  end(): unknown;
  destroy(): unknown;
  once(event: 'drain', listener: () => void): unknown;
}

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
const largeFrameAllowance = new WeakMap<FrameSink, number>();

/**
 * Write an already-serialized frame (or comment).
 * @invariant the backlog allowed is MAX_SSE_BACKLOG_BYTES plus the largest frame above it written since the stream last drained
 * @failure dead connection, or a backlog above that bound (the stream is destroyed) -> false
 */
export function writeSseFrame(res: FrameSink, frame: string): boolean {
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
export function writeSseEvent(res: FrameSink, eventType: string, payload: unknown): boolean {
  try {
    return writeSseFrame(res, sseFrame(eventType, payload));
  } catch {
    return false;
  }
}
