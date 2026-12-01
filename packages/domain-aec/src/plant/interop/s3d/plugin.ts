/**
 * Smart 3D interop plugin (plant 11 S3D), toolset `plant_interop`, slice `doc.plant.s3d`: target profile, project mapping tables, the layered
 * pre-export rule catalogue and the S3D exporters (reference IFC / PCF profiles live with their writers and reach the rules through `view.ts`).
 */

import type { CadPlugin, DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { s3dInteropCatalog } from './catalog';
import { DEFAULT_S3D_PROFILE } from './model';
import { deepMerge } from './profileMerge';
import { runRules } from './rules/engine';
import { ALL_S3D_RULES } from './rules/catalog';
import { s3dSliceErrors } from './validate';
import { installS3dChecker } from './view';

const s3dDocument: DocumentExtension = {
  validate: (raw) => {
    const plant = raw['plant'];
    return isRecord(plant) ? s3dSliceErrors(plant['s3d']) : [];
  },
  derivedEntityIds: () => new Set(),
  restore: (raw) => {
    const plant = raw['plant'];
    const s3d = isRecord(plant) ? plant['s3d'] : undefined;
    if (!isRecord(plant) || !isRecord(s3d) || !isRecord(s3d['profile'])) return raw;
    return { ...raw, plant: { ...plant, s3d: { ...s3d, profile: deepMerge(DEFAULT_S3D_PROFILE, s3d['profile']) } } };
  },
};

export const s3dInteropPlugin: CadPlugin = {
  name: 's3d-interop',
  toolset: 'plant_interop',
  commands: s3dInteropCatalog,
  document: s3dDocument,
  onInstall: () => installS3dChecker((view, layers) => runRules(ALL_S3D_RULES, view, { layers })),
};
