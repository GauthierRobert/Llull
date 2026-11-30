/** A solved analysis whose results carry an exact crack-tip displacement field on a seamed 2D grid (Westergaard centre crack, tip at the origin). */
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { ExecutionContext } from '@core/commands/types';
import type { FeArtifactPort, FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { analysisInputHash } from '@cae/hash/inputHash';
import { meshSummary, resultsSummary } from '@cae/results/summary';
import { barDocument, hashOf } from '../deckFixtures';
import type { PlaneModel } from '@cae/fracture/interactionIntegral';
import { seamedGrid, westergaardDisplacement, type GridOptions } from './ringFixtures';

export interface FeK {
  readonly doc: CadDocument;
  readonly ctx: ExecutionContext;
  readonly analysisId: string;
  readonly exactK: number;
}

export interface FeKOptions {
  readonly grid?: Partial<GridOptions>;
  readonly withDisplacement?: boolean;
  /** Element type written on the mesh block (default CPS8: the grid's own type). */
  readonly blockType?: 'C3D4';
  /** Entity the mesh block claims (default: the analysed box). */
  readonly blockEntity?: string;
  /** Analysis unit system (default N-mm-t-s): the mesh and displacements are scaled, the physical field is the same. */
  readonly unitSystem?: 'N-mm-t-s' | 'N-m-kg-s' | 'lbf-in-slinch-s';
  /** Elements right of x = 0.2 mm go to a second block of an entity without material. */
  readonly twoBlocks?: boolean;
  /** Extra z of the 2D nodes (a non-planar mesh). */
  readonly tiltZ?: number;
  /** A force load on the analysis before it is meshed (the load-in-domain warning). */
  readonly withLoad?: boolean;
  /** A gravity (body force) load on the analysis. */
  readonly gravity?: boolean;
  /** Give the load a mesh node set with one node at this distance (mesh length units) from the tip; absent = the load has no node set. */
  readonly loadRadius?: number;
  /** Give the first support a node set with one node at this distance from the tip. */
  readonly supportRadius?: number;
  /** Make the analysis thermo_static with this temperature field (absent = a static analysis). */
  readonly thermal?: 'uniform' | 'expression' | 'unset';
  /** The second block's entity 'ghost' has the box material and a plane-stress thickness 2 (the box: 1). */
  readonly ghostThickness?: boolean;
}

/** Plane-stress steel (E 210 GPa, nu 0.3), sigma 50 MPa, a = 1 mm: K_I = 50 sqrt(pi 0.001) MPa sqrt(m). */
export function feK(options: FeKOptions = {}): FeK {
  const bar = barDocument(options.thermal === undefined ? {} : { analysisType: 'thermo_static' });
  const unitSystem = options.unitSystem ?? 'N-mm-t-s';
  const length = { 'N-mm-t-s': 1, 'N-m-kg-s': 1e-3, 'lbf-in-slinch-s': 1 / 25.4 }[unitSystem];
  const unit = { 'N-mm-t-s': 'mm', 'N-m-kg-s': 'm', 'lbf-in-slinch-s': 'in' }[unitSystem] as 'mm';
  const loaded = options.withLoad === true ? withLoad(bar.doc, bar.analysisId, bar.boxId) : bar.doc;
  const base =
    options.gravity === true
      ? execute(loaded, 'add_fea_load', {
          analysisId: bar.analysisId,
          name: 'weight',
          kind: 'gravity',
          loadCase: 'LC1',
          category: 'limit',
          vector: [0, -9810, 0],
        }).document
      : loaded;
  const analysisCase = base.analysis?.cases[bar.analysisId];
  let doc: CadDocument =
    analysisCase === undefined || base.analysis === undefined
      ? base
      : {
          ...base,
          units: unit,
          analysis: { ...base.analysis, cases: { ...base.analysis.cases, [bar.analysisId]: { ...analysisCase, unitSystem } } },
        };
  if (options.thermal === 'uniform' || options.thermal === 'expression')
    doc = execute(doc, 'set_temperature_field', {
      analysisId: bar.analysisId,
      source:
        options.thermal === 'uniform'
          ? { kind: 'uniform', value: { value: 120, unit: 'degC' } }
          : { kind: 'expression', expression: '20 + 100 * x', coordinatesUnit: 'mm', temperatureUnit: 'degC' },
    }).document;
  if (options.ghostThickness === true) doc = withGhostThickness(doc, bar.analysisId, bar.boxId);
  const material = { E: 210000, nu: 0.3, state: 'plane_stress' as const };
  const sigma = 50;
  const grid = seamedGrid({
    type: 'CPS8',
    cells: 10,
    half: 0.5,
    displacement: westergaardDisplacement(sigma, 1, material),
    ...options.grid,
  });
  const nodes: FeMeshArtifact['nodes'] = [...grid.coords].map(([id, [x, y]], index) => [
    id,
    x * length,
    y * length,
    index === 0 ? (options.tiltZ ?? 0) : 0,
  ]);
  const mesh: FeMeshArtifact = {
    kind: 'fe_mesh',
    unitSystem,
    mesher: 'test',
    mesherVersion: '1',
    inputHash: analysisInputHash(doc, bar.analysisId, 'mesh'),
    nodes,
    blocks: blocksOf(grid, options, bar.boxId),
    nodeSets: nodeSetsOf(doc, bar.analysisId, grid, options),
    faceSets: {},
    targets: {},
  };
  const results: FeResultsArtifact = {
    kind: 'fe_results',
    meshHash: hashOf(mesh),
    inputHash: analysisInputHash(doc, bar.analysisId, 'full'),
    solver: 'test',
    solverVersion: '1',
    steps: [
      {
        step: 1,
        time: 1,
        fields: {
          DISP: {
            components: ['D1', 'D2', 'D3'],
            values:
              options.withDisplacement === false
                ? {}
                : Object.fromEntries([...grid.displacement].map(([id, [ux, uy]]) => [String(id), [ux * length, uy * length, 0]])),
          },
        },
      },
    ],
  };
  const byHash = new Map<string, FeMeshArtifact | FeResultsArtifact>();
  const meshHash = hashOf(mesh);
  const resultsHash = hashOf(results);
  byHash.set(meshHash, mesh);
  byHash.set(resultsHash, results);
  const store: FeArtifactPort = { get: (hash) => byHash.get(hash) ?? null };
  const ctx: ExecutionContext = { ...defaultContext(), feaArtifacts: store };
  doc = execute(doc, 'record_fe_mesh', { analysisId: bar.analysisId, summary: meshSummary(mesh, meshHash) }, ctx).document;
  doc = execute(
    doc,
    'record_fea_results',
    { analysisId: bar.analysisId, summary: resultsSummary(doc, bar.analysisId, mesh, results, resultsHash) },
    ctx,
  ).document;
  return { doc, ctx, analysisId: bar.analysisId, exactK: sigma * Math.sqrt(Math.PI * 0.001) };
}

const nodeNear = (grid: PlaneModel, radius: number): number[] => {
  let best: [number, number] = [-1, Infinity];
  for (const [id, [x, y]] of grid.coords) {
    const gap = Math.abs(Math.hypot(x, y) - radius);
    if (gap < best[1]) best = [id, gap];
  }
  return [best[0]];
};

function nodeSetsOf(doc: CadDocument, analysisId: string, grid: PlaneModel, options: FeKOptions): Record<string, number[]> {
  const analysisCase = doc.analysis?.cases[analysisId];
  const sets: Record<string, number[]> = {};
  const loadId = analysisCase?.loadOrder[0];
  if (loadId !== undefined && options.loadRadius !== undefined) sets[`L_${loadId}`] = nodeNear(grid, options.loadRadius);
  const supportId = analysisCase?.constraintOrder[0];
  if (supportId !== undefined && options.supportRadius !== undefined) sets[`C_${supportId}`] = nodeNear(grid, options.supportRadius);
  return sets;
}

function withGhostThickness(doc: CadDocument, analysisId: string, boxId: string): CadDocument {
  const box = doc.entities[boxId];
  const analysisCase = doc.analysis?.cases[analysisId];
  if (box === undefined || doc.analysis === undefined || analysisCase === undefined) return doc;
  const parts = {
    ...analysisCase.parts,
    [boxId]: { kind: 'plane_stress' as const, thickness: 1, sourceFacesNear: [] },
    ghost: { kind: 'plane_stress' as const, thickness: 2, sourceFacesNear: [] },
  };
  return {
    ...doc,
    entities: { ...doc.entities, ghost: { ...box, id: 'ghost' } },
    analysis: { ...doc.analysis, cases: { ...doc.analysis.cases, [analysisId]: { ...analysisCase, parts } } },
  };
}

const centreX = (grid: PlaneModel, nodes: readonly number[]): number =>
  nodes.reduce((sum, id) => sum + (grid.coords.get(id)?.[0] ?? 0), 0) / nodes.length;

function blocksOf(grid: PlaneModel, options: FeKOptions, boxId: string): FeMeshArtifact['blocks'] {
  const type = options.blockType ?? 'CPS8';
  const rows = grid.elements.map((element, index) => ({ row: [index + 1, ...element.nodes], x: centreX(grid, element.nodes) }));
  const entityId = options.blockEntity ?? boxId;
  if (options.twoBlocks !== true) return [{ type, entityId, elements: rows.map((entry) => entry.row) }];
  return [
    { type, entityId, elements: rows.filter((entry) => entry.x <= 0.2).map((entry) => entry.row) },
    { type, entityId: 'ghost', elements: rows.filter((entry) => entry.x > 0.2).map((entry) => entry.row) },
  ];
}

function withLoad(doc: CadDocument, analysisId: string, boxId: string): CadDocument {
  const result = execute(doc, 'add_fea_load', {
    analysisId,
    name: 'pull',
    kind: 'force',
    loadCase: 'LC1',
    category: 'limit',
    vector: [1, 0, 0],
    target: { entityId: boxId, facesNear: [[2, 0.5, 0.5]] },
  });
  return result.document;
}
