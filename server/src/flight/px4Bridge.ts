/**
 * PX4 SITL transport (13 FLT M6c): PX4's `simulator_mavlink` connects to a TCP port of the simulator (default 4560) and speaks MAVLink; this is
 * the listening side. One connection at a time: bytes go to the lock-step session (`@dynamics/index`), its frames go back on the same socket.
 * A new connection restarts the vehicle. Host transport only: no physics, no MAVLink knowledge here.
 */
import net from 'node:net';
import type { Px4Session } from '@dynamics/index';

export interface Px4BridgeOptions {
  readonly port: number;
  /** ms of wall time between free-run steps before PX4's first controls (boot sensors); the CLI passes the lock-step length. Default 4. */
  readonly freeRunIntervalMs?: number;
  /** Loopback only by default (the bridge is a local-machine transport). */
  readonly address?: string;
  /** Stop after this many lock-steps. */
  readonly maxSteps?: number;
  /** Stop when PX4 sends nothing for this long once connected; before the first connection wait `startTimeoutMs`. */
  readonly idleTimeoutMs?: number;
  readonly startTimeoutMs?: number;
}

interface Px4BridgeSummary {
  readonly steps: number;
  readonly connections: number;
  readonly stoppedBy: 'max-steps' | 'idle' | 'start-timeout' | 'closed';
  readonly lastError?: string;
}

export interface Px4Bridge {
  /** Bound port (the requested one, or the OS pick for port 0). */
  readonly port: number;
  readonly done: Promise<Px4BridgeSummary>;
  close(): void;
}

export function startPx4Bridge(session: Px4Session, options: Px4BridgeOptions): Promise<Px4Bridge> {
  let steps = 0;
  let connections = 0;
  let lastError: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let finish: (summary: Px4BridgeSummary) => void = () => undefined;
  const done = new Promise<Px4BridgeSummary>((resolve) => {
    finish = resolve;
  });
  const sockets = new Set<net.Socket>();
  const server = net.createServer();
  const stop = (stoppedBy: Px4BridgeSummary['stoppedBy']): void => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    for (const socket of sockets) socket.destroy();
    server.close();
    finish({ steps, connections, stoppedBy, ...(lastError === undefined ? {} : { lastError }) });
  };
  const arm = (ms: number | undefined, reason: Px4BridgeSummary['stoppedBy']): void => {
    clearTimeout(timer);
    if (!stopped && ms !== undefined) timer = setTimeout(() => stop(reason), ms);
  };
  server.on('connection', (socket) => {
    if (sockets.size > 0 || stopped) {
      lastError = 'second connection refused (one PX4 at a time)';
      socket.destroy();
      return;
    }
    connections++;
    sockets.add(socket);
    socket.setNoDelay(true);
    let freeRun: NodeJS.Timeout | undefined = undefined;
    const release = (): void => {
      clearInterval(freeRun);
      freeRun = undefined;
    };
    /** A physics-engine failure ends the run with its message instead of crashing the process. */
    const failed = (error: unknown): void => {
      lastError = error instanceof Error ? error.message : String(error);
      release();
      stop('closed');
    };
    socket.on('close', () => {
      release();
      sockets.delete(socket);
    });
    socket.on('error', (error) => {
      lastError = error.message;
    });
    for (const frame of session.start()) socket.write(frame);
    // PX4's clock moves only on HIL_SENSOR time: until its first controls, keep the sensors flowing on wall time
    freeRun = setInterval(() => {
      try {
        for (const frame of session.freeRun()) socket.write(frame);
      } catch (error) {
        failed(error);
      }
    }, options.freeRunIntervalMs ?? 4);
    arm(options.startTimeoutMs, 'start-timeout');
    socket.on('data', (chunk) => {
      if (stopped) return;
      let result: ReturnType<typeof session.handleBytes>;
      try {
        result = session.handleBytes(chunk, options.maxSteps === undefined ? undefined : options.maxSteps - steps);
      } catch (error) {
        failed(error);
        return;
      }
      if (result.steps > 0) release();
      steps += result.steps;
      const last = options.maxSteps !== undefined && steps >= options.maxSteps;
      for (const frame of result.frames) socket.write(frame);
      if (last) socket.write(new Uint8Array(0), () => stop('max-steps'));
      else arm(options.idleTimeoutMs, 'idle');
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.address ?? '127.0.0.1', () => {
      server.off('error', reject);
      server.on('error', (error) => {
        lastError = error.message;
        stop('closed');
      });
      arm(options.startTimeoutMs, 'start-timeout');
      const address = server.address();
      resolve({ port: typeof address === 'object' && address !== null ? address.port : options.port, done, close: () => stop('closed') });
    });
  });
}
