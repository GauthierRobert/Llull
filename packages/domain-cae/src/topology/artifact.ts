/**
 * The topology artifact (TR-TOP-07): encoding of the density field, assembly from a solver output and
 * the summary recomputed from an artifact (the trust model of 05 4.1: a recorded summary is a claim about an artifact).
 */

import type {
  FeTopologyArtifact,
  FeTopologyMeshArtifact,
  TopologyConstraint,
  TopologyHistoryRow,
  TopologyResultSummary,
  TopologySolverInfo,
  TopologyStudy,
} from '@core/model/topology';
import type { CadDocument } from '@core/model/types';
import { base64ToUint8Array, uint8ArrayToBase64 } from '@lib/base64';
import { toMetres } from '@core/model/units';
import { analysisLengthMetres } from '../shared/defaults';
import { caseOf } from '../shared/access';
import { COMPLIANCE_UNIT, CONSTRAINT_TOLERANCE, HISTORY_ROW_CAP } from './defaults';
import { type TopologyJob } from './job';
import { elasticOf, massOf } from './material';

/** What the solver reports (`result.json` of `llull-compute topopt`); the V1 facts are optional for outputs of earlier binaries. */
export interface TopologySolveOutput {
  readonly compliance: number;
  readonly perLoadCase: Readonly<Record<string, number>>;
  readonly iterations: number;
  readonly status: 'converged' | 'max_iterations';
  readonly history: readonly TopologyHistoryRow[];
  readonly device: 'cpu' | 'gpu';
  readonly deterministic: boolean;
  readonly version: string;
  readonly optimizer?: 'oc' | 'mma';
  readonly constraints?: readonly TopologyConstraint[];
  readonly projection?: { readonly beta: number; readonly eta: number };
  /** Preconditioner the native mesh job used, and its solver / optimiser warnings (`TOP_SOLVER_FALLBACK`, `TOP_OC_GRAVITY`). */
  readonly solverKind?: 'multigrid' | 'jacobi';
  readonly solverWarnings?: readonly { readonly code: string; readonly message: string }[];
}

/** Little-endian float32 bytes of `values` (the layout of `field.bin`). */
export function fieldBytes(values: ArrayLike<number>): Uint8Array {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < values.length; i += 1) view.setFloat32(4 * i, values[i] ?? 0, true);
  return bytes;
}

/** The density field of an artifact, or null when it is not base64 float32 of `nx * ny * nz` values in [0, 1]. */
export function decodeField(artifact: FeTopologyArtifact): Float32Array | null {
  const { nx, ny, nz } = artifact.grid;
  const bytes = base64ToUint8Array(artifact.xPhys);
  if (bytes === null || bytes.length !== 4 * nx * ny * nz) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const field = new Float32Array(nx * ny * nz);
  for (let i = 0; i < field.length; i += 1) {
    const value = view.getFloat32(4 * i, true);
    if (!(value >= -1e-6 && value <= 1 + 1e-6)) return null;
    field[i] = Math.min(1, Math.max(0, value));
  }
  return field;
}

/**
 * Artifact of one run: the field bytes (`field.bin`) and the solver output (`result.json`) with the job they answer.
 * @failure field of the wrong length, or values outside [0, 1] -> an explanation instead of an artifact
 */
export function buildTopologyArtifact(
  job: TopologyJob,
  field: Uint8Array,
  output: TopologySolveOutput,
  jobKind: TopologySolverInfo['job'],
): FeTopologyArtifact | string {
  const artifact: FeTopologyArtifact = {
    kind: 'fe_topology',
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
  return decodeField(artifact) === null
    ? `field.bin is not ${4 * job.grid.nx * job.grid.ny * job.grid.nz} bytes of float32 densities in [0, 1]`
    : artifact;
}

/** At most HISTORY_ROW_CAP rows, evenly spread, always ending with the last iteration. */
function cappedHistory(history: readonly TopologyHistoryRow[]): TopologyHistoryRow[] {
  if (history.length <= HISTORY_ROW_CAP) return [...history];
  const stride = Math.ceil(history.length / HISTORY_ROW_CAP);
  const kept = history.filter((_, index) => index % stride === 0 && index !== history.length - 1);
  return [...kept.slice(0, HISTORY_ROW_CAP - 1), history[history.length - 1] as TopologyHistoryRow];
}

/** Field statistics a summary needs besides the solver's report (what differs between a voxel and a mesh study). */
export interface FieldStats {
  readonly grid: TopologyResultSummary['grid'];
  /** Mean density over the design (volume weighted on a mesh). */
  readonly volumeFraction: number;
  /** Mean 4 x (1 - x) over the design (volume weighted on a mesh). */
  readonly grey: number;
  /** Volume of the design at or above the threshold, document units cubed. */
  readonly thresholdedVolume: number;
}

/**
 * The summary of a recorded solver report: statistics of the field plus the solver's compliance, history and constraint rows, the material flags and
 * the units of the document.
 * @failure unknown analysis -> an explanation instead of a summary
 */
export function assembleSummary(
  doc: CadDocument,
  study: TopologyStudy,
  artifact: FeTopologyArtifact | FeTopologyMeshArtifact,
  fieldHash: string,
  stats: FieldStats,
): TopologyResultSummary | string {
  const analysisCase = caseOf(doc, study.analysisId);
  if (analysisCase === undefined) return `no analysis '${study.analysisId}'`;
  const elastic = elasticOf(doc, study);
  const reasons = typeof elastic === 'string' ? [elastic] : elastic.unverifiedReasons;
  const { volumeFraction, thresholdedVolume } = stats;
  // artifacts of earlier binaries carry no constraint report: the volume constraint is what they all ran under
  // the solver's displacement rows are in the analysis length unit; the report states them in document units, like the study's limits
  const lengthFactor = toMetres(doc, 1) / analysisLengthMetres(analysisCase.unitSystem);
  const constraints = (
    artifact.constraints ?? [
      {
        name: 'volume',
        value: volumeFraction,
        limit: study.volumeFraction,
        satisfied: volumeFraction <= study.volumeFraction * (1 + CONSTRAINT_TOLERANCE),
      },
    ]
  ).map(
    (row): TopologyConstraint =>
      row.name === 'displacement' ? { ...row, value: row.value / lengthFactor, limit: row.limit / lengthFactor } : row,
  );
  const massG = massOf(doc, study, thresholdedVolume);
  return {
    fieldHash,
    inputHash: artifact.inputHash,
    settingsHash: artifact.settingsHash,
    grid: stats.grid,
    iterations: artifact.iterations,
    status: artifact.status,
    compliance: artifact.compliance,
    complianceUnit: COMPLIANCE_UNIT[analysisCase.unitSystem],
    perLoadCase: artifact.perLoadCase,
    volumeFraction,
    grey: stats.grey,
    thresholdedVolume,
    volumeUnit: `${doc.units}^3`,
    ...(massG === null ? {} : { massG }),
    history: cappedHistory(artifact.history),
    solver: artifact.solver,
    optimizer: artifact.optimizer ?? 'oc',
    objective: { kind: study.objective.kind, value: study.objective.kind === 'min_volume' ? volumeFraction : artifact.compliance },
    constraints,
    ...(artifact.projection === undefined ? {} : { projection: artifact.projection }),
    unverified: reasons.length > 0,
    unverifiedReasons: reasons,
    concept: true,
  };
}

/**
 * Summary of a voxel `artifact` for `study`, recomputed from the artifact alone (field statistics) and the document (units, material flags).
 * @invariant compliance, per-load-case values, iterations, status and history are the solver's report; fieldHash binds them to the artifact
 * @failure unknown analysis, or a field that does not decode -> an explanation instead of a summary
 */
export function topologySummary(
  doc: CadDocument,
  study: TopologyStudy,
  artifact: FeTopologyArtifact,
  fieldHash: string,
): TopologyResultSummary | string {
  const field = decodeField(artifact);
  if (field === null) return 'the density field of the artifact does not decode';
  const { grid } = artifact;
  let sum = 0;
  let grey = 0;
  let solid = 0;
  for (const value of field) {
    sum += value;
    grey += 4 * value * (1 - value);
    if (value >= study.settings.threshold.value) solid += 1;
  }
  const voxelVolume = grid.voxel ** 2 * (grid.dimension === 2 ? grid.thickness : grid.voxel);
  return assembleSummary(doc, study, artifact, fieldHash, {
    grid: { nx: grid.nx, ny: grid.ny, nz: grid.nz, active: grid.active, keepIn: grid.keepIn, keepOut: grid.keepOut },
    volumeFraction: sum / Math.max(1, grid.active),
    grey: grey / Math.max(1, grid.active),
    thresholdedVolume: solid * voxelVolume,
  });
}
