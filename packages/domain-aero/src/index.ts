/** Public API of the aerospace domain package: the plugins the composition root installs. */

// sheet metal plugin
export { sheetMetalPlugin } from './sheetmetal/plugin';

// fasteners plugin and the stack type the panels focus
export { fastenersPlugin } from './fasteners/plugin';
export { type FastenerStack } from './fasteners/types';
export { METRIC_BOLT } from './fasteners/metricSet';

// aerodynamics plugin and the vortex-lattice model/kernel the native solver route runs
export { aerodynamicsPlugin } from './aerodynamics/plugin';
export { panelCount, solveBasis } from './aerodynamics/vlmKernel';
export {
  isVlmRefusal,
  resolveVortexLattice,
  VLM_NATIVE_PANEL_CAP,
  VLM_TS_PANEL_CAP,
  vortexLatticeData,
  vortexLatticeParams,
  type VortexLatticeModel,
} from './aerodynamics/vlmModel';

// surfacing plugin
export { surfacingPlugin } from './surfacing/plugin';

// composites plugin
export { compositesPlugin } from './composites/plugin';

// fluids plugin
export { fluidsPlugin } from './fluids/plugin';

// CFD plugin and the flow job the native `cfd_solve` transport runs (case.json + STL in, result.json -> artifact + summary out)
export { cfdPlugin } from './cfd/plugin';
export { buildFlowJob, type FlowDevice, type FlowJob } from './cfd/flowJob';
export { flowResultArtifact, parseFlowResult } from './cfd/flowResult';
export { LBM_CELL_CAP } from './cfd/memoryEstimate';
export { cfdSummary } from './cfd/summary';
export { caseOf as cfdCaseOf } from './cfd/caseDoc';
// Result queries on the recorded field (cfd_probe, cfd_slice, cfd_streamlines transports: job in, query.json + file out -> report)
export { flowQueryInput, parseFlowQuery, trustedResult as trustedFlowResult, type FlowQueryOp } from './cfd/queryInput';
// Their zod params: the host builds the cfd_probe / cfd_slice / cfd_streamlines / cfd_render tool schemas from them (one schema, never a copy)
export { cfdProbeParams, cfdSliceParams, cfdStreamlinesParams } from './cfd/queryParams';
export {
  parseSliceFile,
  parseStreamlinesFile,
  parseSurfaceFile,
  type SliceFile,
  type StreamlinesFile,
  type SurfaceFile,
} from './cfd/resultFiles';
export { buildSurfaceFile } from './cfd/surfaceFile';
export { legend, linesLayer, sliceLayer, UNIT_OF } from './cfd/flowLayers';
export { surfaceLayer } from './cfd/surfaceLayer';
export { FIELD_HEADER_BYTES, flowFieldHeader, flowQueryReport, parseFlowQueryAnswer } from './cfd/queryOutput';
