/**
 * Golden plan of plant 11 S3D (SC-S3D-04, VC-S3D-18): the pump P-101 and the vessel V-101 with the routed line between them, classified in unit U10, the
 * S3D profile and the equipment / codelist / hierarchy / size tables, the check and two package exports. The package steps are read-only: the snapshot is the
 * document with its S3D slice; the package itself is pinned by `s3dPackage.test.ts`. Replay re-mints identical ids (L8).
 */

import type { GoldenAction } from './plans';
import { loadPlan } from '../unit/plant/interop/s3d/planFixtures';

export const s3dPlans: Record<string, GoldenAction[]> = {
  plant_s3d_sc_s3d_04: loadPlan('sc-s3d-04-equipment-package.json').actions.map((action) => ({
    command: action.command,
    params: action.params,
    ...(action.as === undefined ? {} : { as: action.as }),
  })),
};
