/** The SSE plumbing shared by GET /live and GET /viewport/stream: frames, the backlog guard, keepalive and cleanup on close. */

import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { openSseStream } from '../src/http/sseStream';
import { sseFrame, writeSseEvent, writeSseFrame } from '../src/live/sseFrames';

const fakeResponse = (writableLength = 0): Response & { frames: string[] } => {
  const frames: string[] = [];
  return {
    frames,
    writableLength,
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn((chunk: string) => frames.push(chunk) > 0),
    end: vi.fn(),
    destroy: vi.fn(),
  } as unknown as Response & { frames: string[] };
};

afterEach(() => vi.useRealTimers());

describe('sseStream', () => {
  it('frames a named event and writes it', () => {
    const res = fakeResponse();
    expect(sseFrame('capture', { id: 'a' })).toBe('event: capture\ndata: {"id":"a"}\n\n');
    expect(writeSseEvent(res, 'cancel', { id: 'b' })).toBe(true);
    expect(res.frames).toEqual(['event: cancel\ndata: {"id":"b"}\n\n']);
  });

  it('destroys a stream whose backlog exceeds the cap, and reports an unserializable payload as false', () => {
    const slow = fakeResponse(9 * 1024 * 1024);
    expect(writeSseFrame(slow, ':x\n\n')).toBe(false);
    expect(slow.destroy).toHaveBeenCalled();
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    expect(writeSseEvent(fakeResponse(), 'x', cyclic)).toBe(false);
  });

  it('keeps a stream flushing one frame above the cap (a large opening snapshot), drops it past that, and forgets the allowance once drained', () => {
    const drain = new EventEmitter();
    const res = Object.assign(fakeResponse(), { once: drain.once.bind(drain) });
    const big = 'x'.repeat(20 * 1024 * 1024);
    expect(writeSseFrame(res, big)).toBe(true);
    Object.assign(res, { writableLength: big.length });
    expect(writeSseFrame(res, 'event: document\ndata: {}\n\n')).toBe(true);
    expect(res.destroy).not.toHaveBeenCalled();
    Object.assign(res, { writableLength: big.length + 9 * 1024 * 1024 });
    expect(writeSseFrame(res, ':x\n\n')).toBe(false);
    expect(res.destroy).toHaveBeenCalledTimes(1);

    const drained = Object.assign(fakeResponse(), { once: drain.once.bind(drain) });
    expect(writeSseFrame(drained, big)).toBe(true);
    drain.emit('drain');
    Object.assign(drained, { writableLength: 9 * 1024 * 1024 });
    expect(writeSseFrame(drained, ':x\n\n')).toBe(false);
  });

  it('sends SSE headers, keepalives until the client goes, then cleans up once', () => {
    vi.useFakeTimers();
    const req = new EventEmitter() as unknown as Request;
    const res = fakeResponse();
    const onClose = vi.fn();
    openSseStream(req, res, onClose);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/event-stream');
    expect(res.flushHeaders).toHaveBeenCalled();
    vi.advanceTimersByTime(25_000);
    expect(res.frames).toEqual([':keepalive\n\n']);
    (req as unknown as EventEmitter).emit('close');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(res.end).toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(res.frames).toHaveLength(1);
  });
});
