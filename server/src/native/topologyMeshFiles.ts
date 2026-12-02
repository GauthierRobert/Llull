/**
 * `llull-compute topopt` job folder of a mesh study (UNSTRUCTURED_SPEC §11, contract in `solver/crates/llull-topopt/src/unstructured/job.rs`):
 * `nodes.f64` (x y z per node), `elements.u32` (4 / 10 node indices per element), `design_mask.u8`, `fixed.u8` (one byte per DOF), the nodal loads
 * of every load case as `{ dof, value }` rows, and the resume files of an earlier run. Lengths and forces are in the analysis unit system, the
 * filter radius in the analysis length unit.
 */

import type { TopologyMeshJob } from '@cae/index';
import { f64Bytes } from './computeJob';
import { startState, type JobStart, type ResumeKey, type TopologyDevice } from './topologyJobFiles';

/** Little-endian u32 bytes of `values`. */
function u32Bytes(values: Uint32Array): Buffer {
  const bytes = Buffer.alloc(4 * values.length);
  values.forEach((value, index) => bytes.writeUInt32LE(value, 4 * index));
  return bytes;
}

/** What a saved run of a mesh job is matched against: one design value per element, one displacement vector per load case. */
export const meshResumeKey = (job: TopologyMeshJob): ResumeKey => ({
  inputHash: job.inputHash,
  designLength: job.grid.elements,
  displacementsLength: job.loadCases.length * job.grid.dofs,
});

/**
 * The files of the mesh job folder; `start` adds the resume files (the iteration cap counts the iterations already done), `deadlineS` the wall-clock
 * budget after which the job checkpoints.
 */
export function topologyMeshFiles(
  job: TopologyMeshJob,
  device: TopologyDevice,
  start?: JobStart,
  deadlineS?: number,
): Record<string, Buffer | string> {
  const fixed = new Uint8Array(job.grid.dofs);
  for (const dof of job.fixedDofs) fixed[dof] = 1;
  const files: Record<string, Buffer | string> = {
    'nodes.f64': f64Bytes(job.nodes),
    'elements.u32': u32Bytes(job.elements),
    'design_mask.u8': Buffer.from(job.designMask),
    'fixed.u8': Buffer.from(fixed),
  };
  if (start !== undefined) files['start.f64'] = f64Bytes(start.design);
  if (start?.displacements !== undefined) files['start_u.f64'] = f64Bytes(start.displacements);
  if (start?.state !== undefined) {
    files['start_state.json'] = startState(start.state, start.mma !== undefined);
    if (start.mma !== undefined) files['start_mma.f64'] = f64Bytes(start.mma);
  }
  const { settings } = job;
  files['job.json'] = JSON.stringify({
    version: 1,
    discretization: 'mesh',
    mesh: { nodes: 'nodes.f64', elements: 'elements.u32', elementType: job.elementType, designMask: 'design_mask.u8' },
    material: { e0: job.material.youngsModulus, nu: job.material.poisson },
    ...(job.density === undefined ? {} : { density: job.density }),
    preconditioner: settings.solver === 'jacobi' ? 'jacobi' : 'amg',
    ...(settings.amgPrecision === undefined ? {} : { amgPrecision: settings.amgPrecision }),
    ...(job.manufacturing.symmetry.length === 0 ? {} : { symmetry: job.manufacturing.symmetry }),
    volumeFraction: job.volumeFraction,
    objective:
      job.objective.kind === 'min_volume' ? { kind: 'minVolume', maxCompliance: job.objective.maxCompliance } : { kind: 'minCompliance' },
    fixedDofs: 'fixed.u8',
    loadCases: job.loadCases.map((loadCase) => ({
      name: loadCase.name,
      weight: loadCase.weight,
      ...(loadCase.gravity === undefined ? {} : { gravity: loadCase.gravity }),
      loads: loadCase.dofs.map((dof, index) => ({ dof, value: loadCase.values[index] ?? 0 })),
    })),
    settings: {
      penal: settings.penal,
      eminRatio: settings.eminRatio,
      move: settings.move,
      changeTol: settings.changeTol,
      maxIterations: Math.max(1, settings.maxIterations - (start?.iterationsDone ?? 0)),
      filter: { kind: settings.filter.kind, radius: settings.filter.radius },
      optimizer: settings.optimizer,
      ...(job.manufacturing.extrusion === undefined ? {} : { extrusion: job.manufacturing.extrusion }),
      ...(settings.projection === undefined ? {} : { projection: settings.projection }),
      ...(deadlineS === undefined ? {} : { deadlineS }),
      startIteration: start?.iterationsDone ?? 0,
      device,
    },
    ...(start !== undefined ? { startDesign: 'start.f64' } : {}),
    ...(start?.displacements !== undefined ? { startDisplacements: 'start_u.f64' } : {}),
    ...(start?.state !== undefined ? { startState: 'start_state.json' } : {}),
  });
  return files;
}
