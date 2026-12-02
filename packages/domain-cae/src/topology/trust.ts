/**
 * Trust model of a recorded topology result (05 4.1): the summary in the document is a CLAIM about an artifact. Every read path that shows
 * numbers asks `trustedTopology`, which recomputes the summary from the artifact with the summariser `record_topology_result` uses.
 */

import type { FeArtifactPort } from '@core/model/analysis';
import type { FeMeshArtifact } from '@core/model/analysis';
import type { FeTopologyArtifact, FeTopologyMeshArtifact, TopologyResultSummary, TopologyStudy } from '@core/model/topology';
import type { CadDocument } from '@core/model/types';
import { differingKeys, fetchArtifact } from '../shared/trust';
import { decodeField, topologySummary } from './artifact';
import { topologyInputHash, topologySettingsHash } from './hash';
import { decodeMeshField, topologyMeshSummary } from './meshArtifact';
import { isMeshStudy, type MeshStudy } from './model';

/** unsolved (no result) | missing (recorded without its artifact, or the artifact is not on this machine) | stale (inputs changed) | solved | untrusted (the record differs from its artifact). */
type TopologyState = 'unsolved' | 'solved' | 'stale' | 'missing' | 'untrusted';

export interface TrustedTopology {
  readonly state: TopologyState;
  /** Summary recomputed from the artifact; null unless `state` is `solved` (a stale or unverifiable record shows no numbers). */
  readonly summary: TopologyResultSummary | null;
  /** The stored artifact: voxel (`fe_topology`) for a voxel study, `fe_topology_mesh` for a mesh study. */
  readonly artifact: FeTopologyArtifact | FeTopologyMeshArtifact | null;
  /** The density field: per voxel, or per element of `mesh` for a mesh study. */
  readonly field: Float32Array | null;
  /** The 05 mesh a mesh study's result lives on. */
  readonly mesh: FeMeshArtifact | null;
  readonly problem: { readonly code: string; readonly message: string } | null;
}

const nothing = (state: TopologyState, problem: TrustedTopology['problem'] = null): TrustedTopology => ({
  state,
  summary: null,
  artifact: null,
  field: null,
  mesh: null,
  problem,
});

/** `massG` follows the current material density (not an input of the hash without gravity): never compared, so older records stay trusted. */
function withoutMass(summary: TopologyResultSummary): Omit<TopologyResultSummary, 'massG'> {
  const { massG, ...rest } = summary;
  void massG;
  return rest;
}

/** State from the hashes alone (no artifact is read, so `solved` here still has to pass `trustedTopology` before any number is shown). */
function topologyStateOf(doc: CadDocument, study: TopologyStudy): TopologyState {
  const result = study.result;
  if (result === undefined) return 'unsolved';
  if (result.verified === false) return 'missing';
  return result.inputHash === topologyInputHash(doc, study) && result.settingsHash === topologySettingsHash(study.settings)
    ? 'solved'
    : 'stale';
}

type Stored =
  | { readonly code: string; readonly message: string; readonly state: TopologyState }
  | {
      readonly expected: TopologyResultSummary;
      readonly artifact: FeTopologyArtifact | FeTopologyMeshArtifact;
      readonly field: Float32Array | null;
      readonly mesh: FeMeshArtifact | null;
    };

const notFound = (message: string): Stored => ({ code: 'TOP_ARTIFACT_NOT_FOUND', message, state: 'missing' });
const mismatch = (message: string): Stored => ({ code: 'TOP_SUMMARY_MISMATCH', message, state: 'untrusted' });

function voxelArtifactOf(doc: CadDocument, study: TopologyStudy, hash: string, port: FeArtifactPort | null | undefined): Stored {
  const fetched = fetchArtifact(port, hash, 'fe_topology');
  if ('code' in fetched) return fetched.code === 'FEA_SUMMARY_MISMATCH' ? mismatch(fetched.message) : notFound(fetched.message);
  const expected = topologySummary(doc, study, fetched.artifact, hash);
  return typeof expected === 'string'
    ? mismatch(expected)
    : { expected, artifact: fetched.artifact, field: decodeField(fetched.artifact), mesh: null };
}

/** A mesh study's artifact and the 05 mesh it names (both hash-checked). */
function meshArtifactOf(doc: CadDocument, study: MeshStudy, hash: string, port: FeArtifactPort | null | undefined): Stored {
  const fetched = fetchArtifact(port, hash, 'fe_topology_mesh');
  if ('code' in fetched) return fetched.code === 'FEA_SUMMARY_MISMATCH' ? mismatch(fetched.message) : notFound(fetched.message);
  const mesh = fetchArtifact(port, fetched.artifact.meshHash, 'fe_mesh');
  if ('code' in mesh) return mesh.code === 'FEA_SUMMARY_MISMATCH' ? mismatch(mesh.message) : notFound(mesh.message);
  const expected = topologyMeshSummary(doc, study, fetched.artifact, hash, mesh.artifact);
  return typeof expected === 'string'
    ? mismatch(expected)
    : { expected, artifact: fetched.artifact, field: decodeMeshField(fetched.artifact), mesh: mesh.artifact };
}

/**
 * State of the study with its record RE-VERIFIED against the artifact in `port`.
 * @invariant `solved` only when the recorded summary equals the one recomputed from the artifact; no port, an absent artifact or a
 *   `verified: false` record gives `missing`; a differing summary or an artifact that does not hash to its name gives `untrusted`
 */
export function trustedTopology(doc: CadDocument, study: TopologyStudy, port: FeArtifactPort | null | undefined): TrustedTopology {
  const base = topologyStateOf(doc, study);
  const record = study.result;
  if (base !== 'solved' || record === undefined) {
    return nothing(
      base,
      base === 'missing'
        ? { code: 'TOP_ARTIFACT_NOT_FOUND', message: 'the result was recorded without its artifact: run topology_solve here' }
        : null,
    );
  }
  const stored = isMeshStudy(study)
    ? meshArtifactOf(doc, study, record.fieldHash, port)
    : voxelArtifactOf(doc, study, record.fieldHash, port);
  if ('code' in stored) return nothing(stored.state, { code: stored.code, message: stored.message });
  const { expected } = stored;
  const differing = differingKeys(withoutMass(record), withoutMass(expected));
  if (differing.length > 0)
    return nothing('untrusted', {
      code: 'TOP_SUMMARY_MISMATCH',
      message: `the recorded summary differs from the one recomputed from its artifact in: ${differing.join(', ')}`,
    });
  return { state: 'solved', summary: expected, artifact: stored.artifact, field: stored.field, mesh: stored.mesh, problem: null };
}
