/**
 * Shared harness of the CLI-driven production gates: the real Express app on an ephemeral loopback port, driven
 * through the `llull` CLI's server backend (`createRemoteBackend`, exactly what `llull --server` / `--app` sends:
 * `POST /command` and `POST /exchange`), and the live document it edits.
 */

import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { app } from '../../src/index';
import { installGeometryKernel } from '../../src/kernel/geometryKernel';
import { installPathTracePort } from '../../src/native/pathTracePort';
import { _resetLiveDoc, getLiveDoc } from '../../src/live/liveDocument';
import { _resetHistory } from '../../src/live/commandBus';
import { createRemoteBackend } from '../../src/cli/backend';
import { exchangeTool } from '../../src/cli/exchange';
import { resultText } from '../../src/cli/output';
import { withFailureStatus } from '@protocol/commandOutcome';
import type { CadDocument } from '@core/model/types';

export interface ToolOutcome {
  text: string;
  isError: boolean;
  data: unknown;
}

let server: Server | null = null;
let baseUrl = '';
// The backend refuses mutations without a token (SEC_TOKEN_REQUIRED): the harness runs it with a per-run token, like a standalone launch.
const token = randomBytes(24).toString('hex');

export async function startServer(): Promise<void> {
  if (server) return;
  process.env['LLULL_AUTH_TOKEN'] = token;
  // As the real start-up does (lifecycle.ts): without a kernel the FE scenario cannot build its part (FEA_KERNEL_REQUIRED).
  await installGeometryKernel();
  // ... and without the path tracer the visualisation scenario cannot render (NATIVE_TOOL_MISSING).
  installPathTracePort();
  const listening = await new Promise<Server>((resolve) => {
    const started: Server = app.listen(0, '127.0.0.1', () => resolve(started));
  });
  server = listening;
  const address = listening.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
}

export async function stopServer(): Promise<void> {
  const running = server;
  server = null;
  if (running) await new Promise<void>((resolve) => running.close(() => resolve()));
}

/** Fresh live document (optionally a given one) and empty undo history. */
export function resetDocument(doc?: CadDocument): void {
  _resetLiveDoc(doc);
  _resetHistory();
}

export function liveDocument(): CadDocument {
  return getLiveDoc();
}

/** One tool call as `llull exec <tool>` sends it to the running backend; the text is what the CLI prints. */
export async function callTool(tool: string, args: Record<string, unknown>): Promise<ToolOutcome> {
  const backend = createRemoteBackend(baseUrl, { token });
  const raw = exchangeTool(tool) !== undefined ? await backend.exchange(tool, args) : await backend.run(tool, args);
  const outcome = withFailureStatus(tool, raw);
  return { text: resultText(outcome), isError: outcome.isError, data: outcome.data };
}
