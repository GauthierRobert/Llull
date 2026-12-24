/**
 * Face outlines of solids that are not boxes, read by the native kernel (`faceQuery.tessellateFace`, audit C-12): the plane-stress domain and the paired
 * midsurface of a plate with a round hole. Skipped without llull-kernel.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requireTools } from '../../tests/requireTool';
import { planeStressDomain } from '@cae/shell/planeStressFace';
import { pairedMidsurface } from '@cae/shell/facePairing';
import type { MidFace } from '@cae/shell/types';
import type { GeometryKernel } from '@core/geometry/kernel';
import { setGeometryKernel } from '@core/geometry/kernel';
import { recipeOf } from '@core/geometry/recipeOf';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
