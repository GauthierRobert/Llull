/** Every S3D rule (plant 11 S3D, TECHNICAL_SPEC §6; equal to validation/data/s3d_rules.json, contract-tested). */

import { DAT_RULES } from './dat';
import { EQP_RULES } from './eqp';
import { GEN_RULES } from './gen';
import { PID_RULES } from './pid';
import { PIP_RULES } from './pip';
import { REF_RULES } from './ref';
import { STL_RULES } from './stl';
import type { S3dRule } from './types';

export const ALL_S3D_RULES: readonly S3dRule[] = [
  ...GEN_RULES,
  ...REF_RULES,
  ...STL_RULES,
  ...PIP_RULES,
  ...EQP_RULES,
  ...DAT_RULES,
  ...PID_RULES,
];
