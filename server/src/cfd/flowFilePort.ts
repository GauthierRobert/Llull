/** `ExecutionContext.flowFiles` over the CFD file store (`<FE store>/cfd-files`): small slice / streamline files, read back verified by hash. */

import type { FlowFilePort } from '@core/model/flowFiles';
import { defaultFeArtifactStore } from '../fea/artifactStore';
import { cfdFileStore } from './fileStore';

export function defaultFlowFilePort(): FlowFilePort {
  return { get: (sha256) => cfdFileStore(defaultFeArtifactStore().directory).get(sha256) };
}
