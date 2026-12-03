/** fea_mesh of a beam analysis: llull meshes the part lines itself (@cae `buildBeamMesh`), no mesher process (Netgen) is involved. */

import type { FeaHost, FeaToolResult } from '@protocol/index';
import type { MeshRequest } from '@cae/index';
import type { FeArtifactStore } from './artifactStore';
import type { CaeHooks } from './caeHooks';
import { feaFailure } from './feaCommon';

/**
 * @failure a part that is no longer a prism, a target without a beam node, an oversized beam -> the @cae code (FEA_BEAM_*, FEA_TARGET_UNRESOLVED, FEA_MESH_TOO_LARGE)
 */
export function runBeamMesh(
  analysisId: string,
  request: MeshRequest,
  host: FeaHost,
  deps: { store: FeArtifactStore; hooks: CaeHooks },
): FeaToolResult {
  const built = deps.hooks.buildBeamMesh(host.getDoc(), request);
  if ('code' in built) return feaFailure('fea_mesh', built.code, built.message, [analysisId]);
  const { mesh, warnings, notes } = built;
  const meshHash = deps.store.put(mesh);
  const recorded = host.applyCommand('record_fe_mesh', { analysisId, summary: deps.hooks.meshSummary(mesh, meshHash) });
  const counts = mesh.blocks.reduce<Record<string, number>>(
    (all, block) => ({ ...all, [block.type]: (all[block.type] ?? 0) + block.elements.length }),
    {},
  );
  return {
    summary: `fea_mesh: ${mesh.nodes.length} nodes, ${Object.entries(counts)
      .map(([type, n]) => `${n} ${type}`)
      .join(
        ', ',
      )} (${mesh.mesher} ${mesh.mesherVersion}, beam line mesh, no Netgen).${notes.length > 0 ? ` ${notes.join('. ')}.` : ''} ${recorded.summary}${warnings.length > 0 ? ` WARNING: ${warnings.join('; ')}` : ''}`,
    affected: recorded.affected,
    isError: recorded.isError,
    data: {
      meshHash,
      nodes: mesh.nodes.length,
      elements: counts,
      targets: Object.keys(mesh.nodeSets).length,
      facetedParts: [],
      ...(warnings.length > 0 ? { warnings } : {}),
      ...(notes.length > 0 ? { notes } : {}),
    },
  };
}
