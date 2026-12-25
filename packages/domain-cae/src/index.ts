/** Public API of the CAE domain package: the plugins the composition root installs and the pure helpers the host transports call. */

// analysis plugin
export { caePlugin } from './plugin';

// material selection and substitution (PHY-12): plugin
export { selectionPlugin } from './selection/plugin';

// corrosion and compatibility (PHY-13): plugin
export { corrosionPlugin } from './corrosion/plugin';

// electrical bonding and optical balance (PHY-15): plugin
export { electroOpticalPlugin } from './electroOptical/plugin';

// vibro-acoustics hand-off (PHY-20): plugin
export { vibroacousticsPlugin } from './vibroacoustics/plugin';

// space environment: moisture, outgassing, atomic oxygen (PHY-14): plugin
export { environmentPlugin } from './environment/plugin';

// topology optimisation: plugin, job and artifact builders, study lookup
export { topologyPlugin } from './topology/plugin';
export { buildTopologyJob, type TopologyJob, type TopologyJobResult } from './topology/job';
export { buildTopologyArtifact, type TopologySolveOutput, topologySummary } from './topology/artifact';
export { findStudy, isMeshStudy, type MeshStudy } from './topology/model';
export { buildTopologyMeshJob, type TopologyMeshJob, type TopologyMeshJobResult } from './topology/meshJob';
export { buildTopologyMeshArtifact, topologyMeshSummary } from './topology/meshArtifact';

// input hashing and mesh requests for the FEA host
export { analysisInputHash } from './hash/inputHash';
export { meshRequest, type MeshRequest } from './hash/meshRequest';
export { lostTargets, lostTargetText } from './shared/followParts';
export { appliedFactor, factorReport } from './margins/marginMath';
export { firstElasticFrequencyHz } from './results/eigenReport';
export {
  assembleFieldMesh,
  fieldJobTargets,
  FIELD_MESH_LIMITS,
  FIELD_MESH_PAD,
  type FieldPartFigures,
  type FieldPartMesh,
} from './fieldMesh/fieldMesh';

// explicit dynamics: plugin, job and artifact builders
export { explicitPlugin } from './explicit/plugin';
export { buildExplicitJob, type ExplicitJob } from './explicit/job';
export { buildExplicitArtifact, explicitSummary } from './explicit/artifact';

// V// vnvV benchmark judging (CLI benchmarks)
export { adaptLegacyCase, expectedResultsFileSchema, normaliseGrade, type ExpectedCase, type JsonValue } from './vnv/expected';
export { judgeCase, type Measured, type Verdict } from './vnv/judge';
export {
  isStudyRefusal,
  levelDocumentOf,
  planStudy,
  studyParams,
  levelReading,
  STUDY_MAX_ELEMENTS,
  type LevelRun,
  type StudyOptions,
  type StudyPlan,
  type StudyRefusal,
} from './vnv/studyRun';
export { ACCEPTABLE_CODES } from './vnv/studyException';

// shell midsurface geometry and shell result mapping
export { partMidsurfaceGeometry, type MidsurfaceGeometry } from './shell/meshGeometry';
export { mapShellResults } from './shell/shellResults';

// beam parts: llull's own line mesh and the expanded-node result mapping
export { buildBeamMesh, isBeamCase } from './beam/mesh';
export { mapBeamResults } from './beam/results';
export { extractBeamSections } from './beam/sectionMeans';

// solver deck writers (BDF, INP) and unit names
export { writeBdf, type BdfResult } from './decks/bdfWriter';
export { writeInp } from './decks/inpWriter';
export { iterativeSolverDeck } from './decks/solverOption';
export { lengthUnitName, stressPerMpa, stressUnitName } from './decks/units';
export { strengthMpa } from './fatigue/curves';

// result readers/writers, plot rendering and input binding
export { firstNonFinite, parseFrd } from './results/frdReader';
export { splitSpinResults } from './results/spinModes';
export { RESULTS_CAP_BYTES, spinShapeBudgetOf } from './decks/spinSample';
export { parseDat } from './results/datReader';
export { readOp2, type Op2Result, type Op2Tables } from './results/op2Reader';
export { op2ToResults, type Op2Import } from './results/op2Results';
export { writeVtu, type VtuCut, type VtuEncoding } from './results/vtuWriter';
export { meshSummary, resultsSummary } from './results/summary';
export { meshAdequacy, inadequacyReasons } from './results/adequacy';
export { bindingOf, frdBoundHashes, mismatchMessage, UNBOUND_WARNING } from './results/inputBinding';
export { pretensionExtraNodes, pretensionResultMap } from './contact/pretensionDeck';
export { fieldPlotLayout } from './results/fieldPlotSvg';
export { finishRaster, prepareRaster, rasterPixels, type PreparedRaster, type RasterPixels } from './results/fieldRaster';
export { fieldPlotRequest, renderParams } from './results/plotRequest';

// nonlinear solver-log classification
export { classifyNonlinearStop, parseSta, type NonlinearStopCode } from './nonlinear/solverLog';

// thermo-mechanical field import and mapping
export { parseFieldTable, type TableImport } from './thermomech/tableImport';
export { temperatureMappingRequest } from './thermomech/field';
export { mappedFieldArtifact, mappingJobBuffers, readMappedField, type MappingRequest } from './thermomech/mappedField';

// fatigue field evaluation
export { isEvaluationFailure } from './fatigue/evaluate';
export { fatigueFieldArtifact, fatigueFieldInput, FIELD_COMPONENTS, readFatigueField } from './fatigue/feField';

// random-vibration nodal field set-up
export {
  nodalWork,
  randomFieldInput,
  randomFieldReference,
  randomJobJson,
  TS_NODAL_WORK_LIMIT,
  withNodalRms,
  type RandomFieldInput,
} from './dynamics/nodalField';
export { isPostProblem } from './dynamics/randomSetup';

// shared analysis defaults
export { analysisLengthMetres, DEFAULT_FACTORS } from './shared/defaults';
export { NOT_APPROVED } from './contact/codes';
export { privateCreepLawMaterials } from './creep/privateLaw';
