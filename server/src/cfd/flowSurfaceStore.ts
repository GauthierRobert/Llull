/**
 * The surface file of a solve (12 CFD M3b): `surface.stl` (the job) joined with the solver's `surface.bin` fields into one `LLSG` file
 * (`buildSurfaceFile`, @aero), stored content-addressed beside the slices and tagged with the result that owns it, so `cfd_surface`, the overlay and
 * the viewport colour the body from one file. A surface the cap or the join refuses is a note, never a failed solve (the result is still valid).
 */

import type { CfdResultArtifact } from '@core/model/cfdResult';
import { buildSurfaceFile, type FlowJob } from '@aero/index';
import { errorMessage } from '@lib/errorMessage';
import { cfdFileStore, MAX_CFD_FILE_BYTES, type StoredFile } from './fileStore';

export interface StoredSurface {
  readonly file: StoredFile | null;
  /** Why there is no file (empty when there is one). */
  readonly note: string;
}

/** Stores the `LLSG` surface of `artifact` (solved from `job`) under `storeDirectory`, tagged with `resultsHash`. */
export function storeSurfaceFile(job: FlowJob, artifact: CfdResultArtifact, resultsHash: string, storeDirectory: string): StoredSurface {
  try {
    const joined = buildSurfaceFile(job.stl, job.frame, new Uint8Array(Buffer.from(artifact.surfaceBase64, 'base64')));
    if (typeof joined === 'string') return { file: null, note: `no surface file: ${joined}` };
    if (joined.length > MAX_CFD_FILE_BYTES)
      return { file: null, note: `no surface file: ${joined.length} bytes is above what this host serves (${MAX_CFD_FILE_BYTES})` };
    const files = cfdFileStore(storeDirectory);
    const sha256 = files.put(Buffer.from(joined));
    files.tag(sha256, resultsHash, 'surface');
    return { file: { sha256, bytes: joined.length }, note: '' };
  } catch (error) {
    // the bundle is stored and recorded already: a surface that cannot be written is a note, never a failed solve
    return { file: null, note: `no surface file: ${errorMessage(error)}` };
  }
}
