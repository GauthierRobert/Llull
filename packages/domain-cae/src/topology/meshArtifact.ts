/**
 * The artifact of a mesh study (`fe_topology_mesh`): the per-element density field, its assembly from a solver output and the summary recomputed from
 * it (the trust model of 05 4.1). The volume statistics are weighted by the element volumes of the mesh the artifact names, so the summary needs that
 * mesh artifact too.
 */

import type { FeMeshArtifact } from '@core/model/analysis';
import type { FeTopologyMeshArtifact, TopologyResultSummary, TopologySolverInfo } from '@core/model/topology';
import type { CadDocument } from '@core/model/types';
import { base64ToUint8Array, uint8ArrayToBase64 } from '@lib/base64';
import { toMetres } from '@core/model/units';
import { analysisLengthMetres } from '../shared/defaults';
import { caseOf } from '../shared/access';
import { assembleSummary, type TopologySolveOutput } from './artifact';
import { isMeshRefusal, meshDomainOf } from './meshDomain';
import { unitMismatch } from './meshMath';
import type { TopologyMeshJob } from './meshJob';
import type { MeshStudy } from './model';

/** The density of every element of the mesh, or null when the field is not base64 float32 of `grid.elements` values in [0, 1]. */
export function decodeMeshField(artifact: FeTopologyMeshArtifact): Float32Array | null {
  const bytes = base64ToUint8Array(artifact.xPhys);
  if (bytes === null || bytes.length !== 4 * artifact.grid.elements) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const field = new Float32Array(artifact.grid.elements);
  for (let i = 0; i < field.length; i += 1) {
    const value = view.getFloat32(4 * i, true);
    if (!(value >= -1e-6 && value <= 1 + 1e-6)) return null;
    field[i] = Math.min(1, Math.max(0, value));
  }
  return field;
}

/**
 * Artifact of one run of a mesh job: the field bytes (`xPhys.f32`) and the solver output (`result.json`) with the job they answer.
 * @failure field of the wrong length, or values outside [0, 1] -> an explanation instead of an artifact
 */
export function buildTopologyMeshArtifact(
  job: TopologyMeshJob,
  field: Uint8Array,
  output: TopologySolveOutput,
  jobKind: TopologySolverInfo['job'],
): FeTopologyMeshArtifact | string {
  const artifact: FeTopologyMeshArtifact = {
    kind: 'fe_topology_mesh',
    meshHash: job.meshHash,
    inputHash: job.inputHash,
    settingsHash: job.settingsHash,
    grid: job.grid,
    xPhys: uint8ArrayToBase64(field),
    compliance: output.compliance,
    perLoadCase: output.perLoadCase,
    iterations: output.iterations,
    status: output.status,
    history: output.history,
    solver: {
      job: jobKind,
      version: output.version,
      device: output.device,
      deterministic: output.deterministic,
      ...(output.solverKind === undefined ? {} : { kind: output.solverKind }),
      ...(output.solverWarnings === undefined || output.solverWarnings.length === 0 ? {} : { warnings: output.solverWarnings }),
    },
    ...(output.optimizer === undefined ? {} : { optimizer: output.optimizer }),
    ...(output.constraints === undefined ? {} : { constraints: output.constraints }),
    ...(output.projection === undefined ? {} : { projection: output.projection }),
  };
  return decodeMeshField(artifact) === null ? `xPhys.f32 is not ${4 * job.grid.elements} bytes of float32 densities in [0, 1]` : artifact;
}

/**
 * Summary of a mesh `artifact` for `study`: volume-weighted field statistics of the design-domain elements of `mesh`, plus the solver's report.
 * @invariant the artifact must name the study's mesh and have one density per element of `mesh`; `mesh` must be the artifact `artifact.meshHash` names
 * @failure unknown analysis, no mesh, a field that does not decode or does not fit the mesh -> an explanation instead of a summary
 */
export function topologyMeshSummary(
  doc: CadDocument,
  study: MeshStudy,
  artifact: FeTopologyMeshArtifact,
  fieldHash: string,
  mesh: FeMeshArtifact | null,
): TopologyResultSummary | string {
  const analysisCase = caseOf(doc, study.analysisId);
  if (analysisCase === undefined) return `no analysis '${study.analysisId}'`;
  if (artifact.meshHash !== study.discretization.meshHash)
    return `the artifact was built on mesh ${artifact.meshHash.slice(0, 12)}, not the study's mesh`;
  if (mesh === null)
    return `the mesh ${artifact.meshHash.slice(0, 12)} is not in the artifact store: the statistics are volume weighted by its elements`;
  const units = unitMismatch(mesh, analysisCase.unitSystem);
  if (units !== null) return units;
  const field = decodeMeshField(artifact);
  if (field === null) return 'the density field of the artifact does not decode';
  const domain = meshDomainOf(mesh, study.designDomain);
  if (isMeshRefusal(domain)) return domain.message;
  if (domain.count !== artifact.grid.elements || field.length !== domain.count)
    return `the artifact holds ${artifact.grid.elements} elements, the mesh ${domain.count}`;
  const lengthFactor = toMetres(doc, 1) / analysisLengthMetres(analysisCase.unitSystem);
  let volume = 0;
  let weighted = 0;
  let grey = 0;
  let solid = 0;
  for (let element = 0; element < domain.count; element += 1) {
    if (domain.inDesign[element] !== 1) continue;
    const v = domain.volumes[element] ?? 0;
    const x = field[element] ?? 0;
    volume += v;
    weighted += v * x;
    grey += v * 4 * x * (1 - x);
    if (x >= study.settings.threshold.value) solid += v;
  }
  return assembleSummary(doc, study, artifact, fieldHash, {
    grid: artifact.grid,
    volumeFraction: weighted / Math.max(Number.MIN_VALUE, volume),
    grey: grey / Math.max(Number.MIN_VALUE, volume),
    thresholdedVolume: solid / (lengthFactor * lengthFactor * lengthFactor),
  });
}
