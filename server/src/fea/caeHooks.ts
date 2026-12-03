/** The only server module that imports the pure @cae functions the FE transports call (deck writing, result parsing, summaries). */

import type {
  FeArtifactPort,
  FeConvergenceRow,
  FeMeshArtifact,
  FeResultsArtifact,
  MeshSummary,
  ResultsSummary,
} from '@core/model/analysis';
import type { FeMeshAdequacy } from '@core/model/meshAdequacy';
import type { CadDocument } from '@core/model/types';
import type { GeometryKernel } from '@core/geometry/kernel';
import { withFullResolution } from '@core/geometry/entityTriangles';
import { defaultMeshAssetStore } from '../meshAssets/store';
import {
  partMidsurfaceGeometry,
  type MidsurfaceGeometry,
  mapShellResults,
  mapBeamResults,
  extractBeamSections,
  buildBeamMesh,
  isBeamCase,
  analysisInputHash,
  meshRequest,
  type MeshRequest,
  writeBdf,
  type BdfResult,
  writeInp,
  iterativeSolverDeck,
  firstNonFinite,
  parseFrd,
  splitSpinResults,
  spinShapeBudgetOf,
  classifyNonlinearStop,
  parseSta,
  type NonlinearStopCode,
  parseDat,
  readOp2,
  type Op2Result,
  type Op2Tables,
  op2ToResults,
  type Op2Import,
  writeVtu,
  pretensionResultMap,
  type VtuCut,
  type VtuEncoding,
  meshSummary,
  resultsSummary,
  meshAdequacy,
  inadequacyReasons,
  parseFieldTable,
  type TableImport,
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
} from '@cae/index';

export interface CaeCode {
  readonly code: string;
  readonly message: string;
}

export interface CaeHooks {
  meshRequest(doc: CadDocument, analysisId: string): MeshRequest | CaeCode;
  /** Midsurface / plane-stress geometry of a 2D part for the mesher, null for a solid part. */
  partMidsurface(
    doc: CadDocument,
    analysisId: string,
    entityId: string,
    kernel: GeometryKernel | null,
  ): MidsurfaceGeometry | CaeCode | null;
  /** Shell / plane-stress results (then beam results) read back from the CalculiX 3D expansion onto the mesh nodes, with top / bottom fibre stresses (05 OQ 7). */
  mapShellResults(
    doc: CadDocument,
    analysisId: string,
    mesh: FeMeshArtifact,
    steps: FeResultsArtifact['steps'],
    frdText: string,
  ): { readonly steps: FeResultsArtifact['steps'] } | CaeCode;
  /** Beam section means from the printed `.dat` integration-point tables (stored as `beamSections`) and the `.dat` without those tables. */
  extractBeamSections: typeof extractBeamSections;
  /** Every part of the analysis is a beam: fea_mesh meshes the lines itself (no Netgen). */
  isBeamCase(doc: CadDocument, analysisId: string): boolean;
  buildBeamMesh(
    doc: CadDocument,
    request: MeshRequest,
  ): { readonly mesh: FeMeshArtifact; readonly warnings: string[]; readonly notes: string[] } | CaeCode;
  analysisInputHash(doc: CadDocument, analysisId: string, scope: 'mesh' | 'full'): string;
  /** `deckText` with its static steps on the iterative solver, or the refusal for a case it does not suit. */
  iterativeSolverDeck(doc: CadDocument, analysisId: string, deckText: string): { readonly text: string } | CaeCode;
  writeInp(
    doc: CadDocument,
    analysisId: string,
    mesh: FeMeshArtifact,
    artifacts: FeArtifactPort | null,
  ): { readonly text: string } | CaeCode;
  /** Nastran bulk data of a static / modal / buckling analysis (05 §5.6). */
  writeBdf(doc: CadDocument, analysisId: string, mesh: FeMeshArtifact, artifacts: FeArtifactPort | null): BdfResult;
  /** VTK XML UnstructuredGrid of a mesh and optional results. */
  writeVtu(
    mesh: FeMeshArtifact,
    results: FeResultsArtifact | null,
    encoding: VtuEncoding,
    cut?: VtuCut | null,
  ): { readonly text: string; readonly cells: number; readonly dropped: number };
  /** The duplicate nodes of a pretensioned case (cut of the bolts on this mesh), null without bolts. */
  pretensionResultMap(doc: CadDocument, analysisId: string, mesh: FeMeshArtifact): VtuCut | null;
  readOp2(bytes: Uint8Array): Op2Result;
  op2ToResults(doc: CadDocument, analysisId: string, mesh: FeMeshArtifact, meshHash: string, op2: Op2Tables): Op2Import;
  parseFrd(text: string): FeResultsArtifact['steps'];
  /** Spin sweep: the unspun result sets and the MAC matrices of the spun modal steps (`speeds` 0: pass through). */
  splitSpinResults: typeof splitSpinResults;
  /** Byte budget the deck gives the spun mode shapes of a sweep (undefined without a sweep). */
  spinShapeBudgetOf: typeof spinShapeBudgetOf;
  /** Where the first non-finite value of parsed result steps is, or null. */
  firstNonFinite(steps: FeResultsArtifact['steps']): string | null;
  parseDat(text: string): NonNullable<FeResultsArtifact['dat']>;
  /** CalculiX `.sta` increment table of a nonlinear solve (one row per increment). */
  parseSta(text: string): FeConvergenceRow[];
  /** Why a nonlinear run stopped (increment too small / INC reached / no convergence), null for any other failure. */
  classifyNonlinearStop(log: string): NonlinearStopCode | null;
  /** CSV `x,y,z,T` -> the `fe_table` artifact of a temperature field (PHY-04 TR-TMC-14). */
  parseFieldTable(csv: string, coordinatesUnit: string, temperatureUnit: string): TableImport;
  /** Through-thickness adequacy of the solid tetrahedra (TR-INT-07), recorded on the results artifact. */
  meshAdequacy(mesh: FeMeshArtifact): FeMeshAdequacy;
  /** Why each non-adequate part is non-adequate (empty when adequate). */
  inadequacyReasons(adequacy: FeMeshAdequacy): string[];
  meshSummary(mesh: FeMeshArtifact, meshHash: string): MeshSummary;
  /** PHY-00 convergence study: the levels to run (planStudy), the document as a level meshes it, the record params from the level runs. */
  planStudy(doc: CadDocument, analysisId: string, options: StudyOptions): StudyPlan | StudyRefusal;
  isStudyRefusal(value: object): value is StudyRefusal;
  levelDocumentOf: typeof levelDocumentOf;
  studyParams(
    doc: CadDocument,
    analysisId: string,
    plan: StudyPlan,
    runs: readonly LevelRun[],
    extra: { readonly formalOrder?: number | undefined; readonly safetyFactor?: number | undefined },
  ): Record<string, unknown> | StudyRefusal;
  /** The quantity's value at one finished level (null when the results do not hold it): the running readout of a study. */
  levelReading: typeof levelReading;
  /** Largest level mesh a study runs (tetrahedra). */
  readonly maxStudyElements: number;
  resultsSummary(
    doc: CadDocument,
    analysisId: string,
    mesh: FeMeshArtifact,
    results: FeResultsArtifact,
    resultsHash: string,
  ): ResultsSummary;
}

export const caeHooks: CaeHooks = {
  meshRequest,
  partMidsurface: partMidsurfaceGeometry,
  mapShellResults: (doc, analysisId, mesh, steps, frdText) => {
    const shells = mapShellResults(doc, analysisId, mesh, steps, frdText);
    return 'code' in shells ? shells : mapBeamResults(doc, analysisId, mesh, shells.steps, frdText);
  },
  buildBeamMesh,
  extractBeamSections,
  isBeamCase,
  analysisInputHash,
  // a printed part reads its triangles for the skin fraction: an asset-backed one must carry its full mesh (14 FLL-M3, as buildTopologyJob)
  iterativeSolverDeck,
  writeInp: (doc, analysisId, mesh, artifacts) =>
    writeInp(
      withFullResolution(doc, Object.keys(doc.analysis?.cases[analysisId]?.printed ?? {}), defaultMeshAssetStore()),
      analysisId,
      mesh,
      artifacts,
    ),
  writeBdf,
  writeVtu,
  pretensionResultMap,
  readOp2,
  op2ToResults,
  parseFrd,
  splitSpinResults,
  spinShapeBudgetOf,
  firstNonFinite,
  parseDat,
  parseSta,
  classifyNonlinearStop,
  parseFieldTable,
  meshSummary,
  resultsSummary,
  meshAdequacy,
  inadequacyReasons,
  planStudy,
  isStudyRefusal,
  levelDocumentOf,
  studyParams,
  levelReading,
  maxStudyElements: STUDY_MAX_ELEMENTS,
};
