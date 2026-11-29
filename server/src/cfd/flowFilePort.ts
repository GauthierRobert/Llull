/** `ExecutionContext.flowFiles` over the CFD file store (`<FE store>/cfd-files`): small slice / streamline files, size-checked before any read, verified by hash, with the result that stored them. */

import { statSync } from 'node:fs';
import type { FlowFilePort } from '@core/model/flowFiles';
import { defaultFeArtifactStore } from '../fea/artifactStore';
import { cfdFileStore, MAX_CFD_FILE_BYTES } from './fileStore';

export function defaultFlowFilePort(maxBytes: number = MAX_CFD_FILE_BYTES): FlowFilePort {
  return {
    get(sha256) {
      const files = cfdFileStore(defaultFeArtifactStore().directory);
      const file = files.pathOf(sha256);
      if (file === null) return { ok: false, reason: 'missing' };
      try {
        if (statSync(file).size > maxBytes) return { ok: false, reason: 'too_large' };
      } catch {
        return { ok: false, reason: 'missing' };
      }
      const bytes = files.get(sha256);
      return bytes === null ? { ok: false, reason: 'missing' } : { ok: true, bytes, owners: files.owners(sha256) };
    },
  };
}
