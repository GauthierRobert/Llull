/**
 * Barrel — the public surface of the host protocol package, imported by `server/` (backend + CLI) and tests. Types and
 * helpers used only inside one module stay private to it. Transports (HTTP routes, the CLI) belong in `server/`.
 */

export { shapeToolCallContent } from './toolResult';
export { redactLicensedOutcome } from './redactLicensed';
export { CONVENTIONS_GUIDE } from './guide';
export type { Capabilities, EngineTool, EngineToolId, KernelCapability } from './capabilities';

export type { CadExchangePort, DwgConverterPort, ExchangeFilesPort, ProgramRun } from './exchangeTools';
export { buildExchangeToolDefinitions, applyExchangeToolCall, exportStepFile } from './exchangeTools';

export type {
  AmCalibrationOptions,
  ConvergenceStudyOptions,
  FeaSolveOptions,
  FeaToolsPort,
  FeaHost,
  FeaToolResult,
  FieldTableInput,
  FeaExportFormat,
  ResultsFileInput,
} from './feaTools';
export { buildFeaToolDefinitions, FEA_SOLVE_THREADS, FEA_SOLVE_TIMEOUT_S } from './feaTools';
export { buildLibraryToolDefinitions, type MaterialLibraryStorePort, type LibraryRegistration } from './libraryTools';
export { buildNativeToolDefinitions, nativeLinesForwardedKeys } from './nativeTools';

export { buildAllTools, buildHostToolDefinitions, searchTools } from './discovery';

export type { ToolsetName } from './toolsets';
export { TOOLSET_NAMES, TOOLSETS, TOOLSET_SEE_ALSO, isToolsetName, toolsetOf } from './toolsets';
