/**
 * Local backend lifecycle: a port stable across launches (same origin -> same localStorage), start the server bundle,
 * wait for `/health`, stop on quit. The launcher is injected (`utilityProcess.fork` / `child_process.fork` in tests).
 */
import fs from 'fs';
import net from 'net';
import path from 'path';
import { errorMessage } from '@lib/errorMessage';
import { isRecord } from '@lib/isRecord';
import { killPidTree } from '@server/process/childProcesses';
import { isHealthy } from '@server/client/restClient';
import { readJsonFile } from '@server/persistence/readJsonFile';
import { writeFileAtomic } from '@server/persistence/writeFileAtomic';

/** Default local port; any free port replaces it when taken (then remembered). */
export const DEFAULT_DESKTOP_PORT = 47827;

const HEALTH_TIMEOUT_MS = 30_000;
const HEALTH_POLL_MS = 150;
const STOP_TIMEOUT_MS = 8_000;

function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

function anyFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

const settingsPath = (userDataDir: string): string => path.join(userDataDir, 'desktop-settings.json');

function rememberedPort(userDataDir: string): number | null {
  const parsed = readJsonFile(settingsPath(userDataDir));
  const port = isRecord(parsed) ? parsed['port'] : undefined;
  return typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}

/** The remembered port when free, else the default when free, else any free port (remembered). */
export async function chooseBackendPort(userDataDir: string): Promise<number> {
  const preferred = rememberedPort(userDataDir) ?? DEFAULT_DESKTOP_PORT;
  const port = (await canListen(preferred)) ? preferred : await anyFreePort();
  if (port !== rememberedPort(userDataDir)) {
    fs.mkdirSync(userDataDir, { recursive: true });
    writeFileAtomic(settingsPath(userDataDir), JSON.stringify({ port }, null, 2));
  }
  return port;
}

/** Fits Electron UtilityProcess and ChildProcess. */
interface BackendProcess {
  /** Set once the process started. */
  readonly pid?: number | undefined;
  kill(): boolean;
  once(event: 'exit', listener: (code: number | null) => void): unknown;
}

export type ForkBackend = (entry: string, env: Record<string, string>) => BackendProcess;

export interface RunningBackend {
  readonly url: string;
  /** The backend process id (undefined before it started). */
  readonly pid?: number | undefined;
  /** Called when the process exits on its own after it started answering (a crash), never for `stop()`. */
  onUnexpectedExit(listener: (code: number | null) => void): void;
  /** Resolves once the process exited (killed after a grace period). */
  stop(): Promise<void>;
}

async function waitForHealth(url: string, exited: () => string | null, token?: string): Promise<void> {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  for (;;) {
    const exitReason = exited();
    if (exitReason !== null) throw new Error(exitReason);
    if (await isHealthy(url, undefined, undefined, token)) return;
    if (Date.now() > deadline) throw new Error(`the local backend did not answer ${url}/health within ${HEALTH_TIMEOUT_MS} ms`);
    await new Promise((resolve) => setTimeout(resolve, HEALTH_POLL_MS));
  }
}

/** Resolves once `/health` answers (and, given the per-launch `token`, proves it knows it: a process that took the port in the gap is not accepted). @failure exits or never answers -> rejects (process killed) */
export async function startBackend(
  fork: ForkBackend,
  entry: string,
  env: Record<string, string>,
  url: string,
  token?: string,
): Promise<RunningBackend> {
  if (!fs.existsSync(entry)) throw new Error(`backend bundle missing: ${entry} (run npm run build in desktop/)`);
  const child = fork(entry, env);
  let exitReason: string | null = null;
  let started = false;
  let stopping = false;
  const crashListeners: ((code: number | null) => void)[] = [];
  let crashed: { readonly code: number | null } | null = null; // kept so a listener added after the crash still hears it
  const exited = new Promise<void>((resolve) => {
    child.once('exit', (code) => {
      exitReason = `the local backend exited (code ${String(code)})`;
      resolve();
      if (!started || stopping) return;
      crashed = { code };
      for (const listener of crashListeners) listener(code);
    });
  });
  try {
    await waitForHealth(url, () => exitReason, token);
  } catch (error) {
    child.kill();
    throw new Error(errorMessage(error), { cause: error });
  }
  started = true;
  if (exitReason !== null) crashed = { code: null }; // it ended right after its last health answer
  return {
    url,
    pid: child.pid,
    onUnexpectedExit: (listener) => {
      crashListeners.push(listener);
      if (crashed !== null) listener(crashed.code);
    },
    stop: async () => {
      stopping = true;
      if (exitReason !== null) return;
      // the whole tree: the server's native jobs (llull-compute) run detached and would outlive a plain kill of the server on Windows
      if (child.pid !== undefined) killPidTree(child.pid, () => void child.kill());
      else child.kill();
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, STOP_TIMEOUT_MS))]);
    },
  };
}
