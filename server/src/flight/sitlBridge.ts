/**
 * ArduPilot JSON SITL transport (13 FLT M6): a loopback UDP socket on the physics port (default 9002). Each servo packet goes to the
 * lock-step session (`@dynamics/index`), the JSON state goes back to the packet's source address. Host transport only: no physics here.
 */
import dgram from 'node:dgram';
import type { SitlSession } from '@dynamics/index';

export interface SitlBridgeOptions {
  readonly port: number;
  /** Loopback only by default (the bridge is a local-machine transport). */
  readonly address?: string;
  /** Stop after this many answered frames. */
  readonly maxFrames?: number;
  /** Stop when no packet arrives for this long (ms) once the first one came; before it, wait `startTimeoutMs`. */
  readonly idleTimeoutMs?: number;
  readonly startTimeoutMs?: number;
}

interface SitlBridgeSummary {
  readonly frames: number;
  readonly refused: number;
  readonly stoppedBy: 'max-frames' | 'idle' | 'start-timeout' | 'closed';
  readonly lastError?: string;
}

export interface SitlBridge {
  /** Bound port (the requested one, or the OS pick for port 0). */
  readonly port: number;
  readonly done: Promise<SitlBridgeSummary>;
  close(): void;
}

export function startSitlBridge(session: SitlSession, options: SitlBridgeOptions): Promise<SitlBridge> {
  const socket = dgram.createSocket('udp4');
  let frames = 0;
  let refused = 0;
  let lastError: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  let finish: (summary: SitlBridgeSummary) => void = () => undefined;
  const done = new Promise<SitlBridgeSummary>((resolve) => {
    finish = resolve;
  });
  const stop = (stoppedBy: SitlBridgeSummary['stoppedBy']): void => {
    clearTimeout(timer);
    try {
      socket.close();
    } catch {
      // already closed
    }
    finish({ frames, refused, stoppedBy, ...(lastError === undefined ? {} : { lastError }) });
  };
  const arm = (ms: number | undefined, reason: SitlBridgeSummary['stoppedBy']): void => {
    clearTimeout(timer);
    if (ms !== undefined) timer = setTimeout(() => stop(reason), ms);
  };
  socket.on('message', (message, remote) => {
    const result = session.handlePacket(message);
    if ('error' in result) {
      refused++;
      lastError = result.error;
      return;
    }
    frames++;
    const last = options.maxFrames !== undefined && frames >= options.maxFrames;
    // close only once the last reply has left the socket
    socket.send(result.reply, remote.port, remote.address, (error) => {
      if (error !== null) lastError = `send failed: ${error.message}`;
      if (last) stop('max-frames');
    });
    if (!last) arm(options.idleTimeoutMs, 'idle');
  });
  return new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(options.port, options.address ?? '127.0.0.1', () => {
      socket.off('error', reject);
      socket.on('error', (error) => {
        lastError = error.message;
        stop('closed');
      });
      arm(options.startTimeoutMs, 'start-timeout');
      resolve({ port: socket.address().port, done, close: () => stop('closed') });
    });
  });
}
