/** `ExecutionContext.flowFiles` over the CFD file store (`<FE store>/cfd-files`): small slice / streamline files, size-checked before any read, verified by hash, with the result that stored them. */

import { statSync } from 'node:fs';
import type { FlowFilePort } from '@core/model/flowFiles';
import { defaultFeArtifactStore } from '../fea/artifactStore';
import { cfdFileStore, MAX_CFD_FILE_BYTES } from './fileStore';

export const defaultFlowFilePort = (maxBytes: number = MAX_CFD_FILE_BYTES): FlowFilePort =>
  flowFilePortOver(defaultFeArtifactStore().directory, maxBytes);

/** The port over the CFD file store under `artifactDirectory` (the size is checked by `stat` before any read or hash). */
export function flowFilePortOver(artifactDirectory: string, maxBytes: number = MAX_CFD_FILE_BYTES): FlowFilePort {
  return {
    get(sha256) {
      const files = cfdFileStore(artifactDirectory);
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
