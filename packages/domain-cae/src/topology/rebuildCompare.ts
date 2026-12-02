/** The comparison of a rebuilt solid with the optimum of a trusted result, whichever discretization the study has. */

import type { TopologyStudy } from '@core/model/topology';
import { toMetres } from '@core/model/units';
import type { CadDocument } from '@core/model/types';
import { analysisLengthMetres } from '../shared/defaults';
import { caseOf } from '../shared/access';
import { isMeshRefusal, meshDomainOf } from './meshDomain';
import { compareMeshRebuild } from './meshRebuild';
import { isMeshStudy } from './model';
import { compareRebuild, type Comparison } from './rebuild';
import type { TrustedTopology } from './trust';

/**
 * Voxel (voxel study) or volume-weighted element (mesh study) comparison of `entityId` with the thresholded field of `trusted`.
 * @failure unknown / non-solid entity, a mesh that is not available, an artifact of the other discretization -> a message
 */
export function compareToOptimum(
  doc: CadDocument,
  study: TopologyStudy,
  trusted: TrustedTopology & { readonly field: Float32Array; readonly artifact: NonNullable<TrustedTopology['artifact']> },
  entityId: string,
): Comparison | string {
  const { artifact } = trusted;
  if (!isMeshStudy(study))
    return artifact.kind === 'fe_topology'
      ? compareRebuild(doc, study, artifact, trusted.field, entityId)
      : 'the artifact is not a voxel field';
  const analysisCase = caseOf(doc, study.analysisId);
  if (trusted.mesh === null || analysisCase === undefined) return 'the mesh of the result is not available';
  const domain = meshDomainOf(trusted.mesh, study.designDomain);
  if (isMeshRefusal(domain)) return domain.message;
  return compareMeshRebuild(doc, study, domain, trusted.field, entityId, toMetres(doc, 1) / analysisLengthMetres(analysisCase.unitSystem));
}
