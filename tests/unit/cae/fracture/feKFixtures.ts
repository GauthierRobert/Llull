/** A solved analysis whose results carry an exact crack-tip displacement field on a seamed 2D grid (Westergaard centre crack, tip at the origin). */
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { ExecutionContext } from '@core/commands/types';
import type { FeArtifactPort, FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { analysisInputHash } from '@cae/hash/inputHash';
import { meshSummary, resultsSummary } from '@cae/results/summary';
import { barDocument, hashOf } from '../deckFixtures';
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
}

/** Plane-stress steel (E 210 GPa, nu 0.3), sigma 50 MPa, a = 1 mm: K_I = 50 sqrt(pi 0.001) MPa sqrt(m). */
export function feK(options: FeKOptions = {}): FeK {
  const bar = barDocument();
  let doc = bar.doc;
  const material = { E: 210000, nu: 0.3, state: 'plane_stress' as const };
  const sigma = 50;
  const grid = seamedGrid({
    type: 'CPS8',
    cells: 10,
    half: 0.5,
    displacement: westergaardDisplacement(sigma, 1, material),
    ...options.grid,
  });
  const nodes: FeMeshArtifact['nodes'] = [...grid.coords].map(([id, [x, y]]) => [id, x, y, 0]);
  const mesh: FeMeshArtifact = {
    kind: 'fe_mesh',
    unitSystem: 'N-mm-t-s',
    mesher: 'test',
    mesherVersion: '1',
    inputHash: analysisInputHash(doc, bar.analysisId, 'mesh'),
    nodes,
    blocks: [
      {
        type: options.blockType ?? 'CPS8',
        entityId: options.blockEntity ?? bar.boxId,
        elements: grid.elements.map((element, index) => [index + 1, ...element.nodes]),
      },
    ],
    nodeSets: {},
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
                : Object.fromEntries([...grid.displacement].map(([id, [ux, uy]]) => [String(id), [ux, uy, 0]])),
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
