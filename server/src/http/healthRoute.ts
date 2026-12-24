/**
 * GET /health: liveness, the active kernel and the autosave state. Behind the Host allowlist like every route; only a challenge probe (proof of
 * the per-launch token, nothing else) skips the Host check, so it is mounted before the app-wide Host guard.
 */

import { createHmac } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import { getActiveKernelName, getKernelStatus } from '../kernel/geometryKernel';
import { getAutosaveStatus } from '../live/liveDocument';
import { isInsecureNoToken, isLoopbackHost } from './security';

const isChallengeProbe = (challenge: unknown): boolean => typeof challenge === 'string' && challenge !== '';

export function buildHealthRouter(hostGuard: RequestHandler): Router {
  const router = Router();
  router.get(
    '/health',
    (req, res, next) => (isChallengeProbe(req.query['challenge']) ? next() : hostGuard(req, res, next)),
    (req, res) => {
      // With ?challenge=<hex> the answer carries HMAC-SHA256(token, challenge): proof that this process knows the per-launch token (the desktop uses it so a
      // process that grabbed the port first is never taken for the backend).
      const token = process.env['LLULL_AUTH_TOKEN'];
      const challenge = req.query['challenge'];
      const proof =
        typeof challenge === 'string' && challenge !== '' && token !== undefined && token !== ''
          ? createHmac('sha256', token).update(challenge).digest('hex')
          : undefined;
      const insecure = isInsecureNoToken() && (token === undefined || token === '');
      // A challenge probe from a foreign Host learns nothing but liveness and the proof.
      if (!isLoopbackHost(req.headers['host'])) {
        res.json({ status: 'ok', ...(proof !== undefined ? { proof } : {}) });
        return;
      }
      res.json({
        status: 'ok',
        kernel: getActiveKernelName(),
        kernelStatus: getKernelStatus(),
        autosave: getAutosaveStatus(),
        ...(insecure ? { insecure: true } : {}),
        ...(proof !== undefined ? { proof } : {}),
      });
    },
  );
  return router;
}
