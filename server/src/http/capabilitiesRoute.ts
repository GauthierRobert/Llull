/** GET /capabilities: the engines of this machine (`@protocol/capabilities`), under the read policy of `GET /live/snapshot`. */

import { Router, type RequestHandler } from 'express';
import { createCapabilityProbe } from '../host/capabilities';
import { guardRead } from './security';

export function buildCapabilitiesRouter(restLimiter: RequestHandler, probe = createCapabilityProbe()): Router {
  const router = Router();
  router.get('/capabilities', restLimiter, guardRead(), (_req, res, next) => {
    probe().then((found) => res.status(200).json(found), next);
  });
  return router;
}
