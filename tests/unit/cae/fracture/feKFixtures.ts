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
import { seamedGrid, westergaardDisplacement, type Disp, type GridOptions } from './ringFixtures';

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
  /** Also a force load of load case LC2 (never checked for the default LC1). */
  readonly otherCaseLoad?: boolean;
  /** Give the load a mesh node set with one node at this distance (mesh length units) from the tip; absent = the load has no node set. */
  readonly loadRadius?: number;
  /** Give the first support a node set with one node at this distance from the tip. */
  readonly supportRadius?: number;
  /** Make the analysis thermo_static with this temperature field (absent = a static analysis). */
  readonly thermal?: 'uniform' | 'reference' | 'expression' | 'unset';
  /** thermal only: the steel has no CTE model. */
  readonly noCte?: boolean;
  /** thermal only: three directional (orthotropic) CTE models instead of one isotropic. */
  readonly directionalCte?: boolean;
  /** Analysis type (default static); nonlinear_static states nlgeom false (or true with `nlgeom`). */
  readonly analysisType?: 'modal' | 'nonlinear_static';
  readonly nlgeom?: boolean;
  /** nonlinear_static: the default constitutive set of the steel has a J2 plastic law. */
  readonly plastic?: boolean;
  /** thermal only: a CTE that rises with temperature (instantaneous table 10e-6 at 273 K to 14e-6 at 473 K) instead of the constant one. */
  readonly cteVariable?: boolean;
  /** thermal only: the CTE model's basis is 'unspecified' (unverified) instead of 'typical'. */
  readonly cteUnverified?: boolean;
  /** thermal only: validity range (K) of the constant CTE model (default: unrestricted). */
  readonly cteValidityK?: readonly [number, number];
  /** thermal only: leave the CTE basis unstated (the provider refuses it). */
  readonly noCteBasis?: boolean;
  /** thermal only: add the free thermal expansion of the temperature field (stress-free, compatible) to the displacement field. */
  readonly freeExpansion?: boolean;
  /** false: no mechanical (Westergaard) field, only what freeExpansion adds; exactK is then 0. */
  readonly mechanical?: boolean;
  /** Half-model (grid.upperOnly): the support on the free edge ahead of the tip (default none). */
  readonly edgeSupport?: 'symmetry' | 'roller' | 'fixed' | 'pinned' | 'roller_wrong_dof' | 'none';
  /** The second block's entity 'ghost' has the box material and a plane-stress thickness 2 (the box: 1). */
  readonly ghostThickness?: boolean;
}

/** Plane-stress steel (E 210 GPa, nu 0.3), sigma 50 MPa, a = 1 mm: K_I = 50 sqrt(pi 0.001) MPa sqrt(m). */
export function feK(options: FeKOptions = {}): FeK {
  const bar = barDocument({ analysisType: options.thermal !== undefined ? 'thermo_static' : (options.analysisType ?? 'static') });
  const unitSystem = options.unitSystem ?? 'N-mm-t-s';
  const length = { 'N-mm-t-s': 1, 'N-m-kg-s': 1e-3, 'lbf-in-slinch-s': 1 / 25.4 }[unitSystem];
  const unit = { 'N-mm-t-s': 'mm', 'N-m-kg-s': 'm', 'lbf-in-slinch-s': 'in' }[unitSystem] as 'mm';
  const loaded = options.withLoad === true ? withLoad(bar.doc, bar.analysisId, bar.boxId) : bar.doc;
  const withOther =
    options.otherCaseLoad === true
      ? execute(loaded, 'add_fea_load', {
          analysisId: bar.analysisId,
          name: 'other',
          kind: 'force',
          loadCase: 'LC2',
          category: 'limit',
          vector: [1, 0, 0],
          target: { entityId: bar.boxId, facesNear: [[2, 0.5, 0.5]] },
        }).document
      : loaded;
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
      : withOther;
  const analysisCase = base.analysis?.cases[bar.analysisId];
  let doc: CadDocument =
    analysisCase === undefined || base.analysis === undefined
      ? base
      : {
          ...base,
          units: unit,
          analysis: { ...base.analysis, cases: { ...base.analysis.cases, [bar.analysisId]: { ...analysisCase, unitSystem } } },
        };
  doc = withMaterialLaws(doc, options);
  if (options.analysisType === 'nonlinear_static')
    doc = execute(doc, 'set_nonlinear_controls', { analysisId: bar.analysisId, nlgeom: options.nlgeom === true }).document;
  if (options.thermal !== undefined && options.thermal !== 'unset')
    doc = execute(doc, 'set_temperature_field', {
      analysisId: bar.analysisId,
      source:
        options.thermal === 'uniform' || options.thermal === 'reference'
          ? { kind: 'uniform', value: { value: options.thermal === 'uniform' ? 120 : 20, unit: 'degC' } }
          : { kind: 'expression', expression: '20 + 100 * x', coordinatesUnit: 'mm', temperatureUnit: 'degC' },
      ...(options.noCteBasis === true
        ? {}
        : {
            cteBasis: {
              steel:
                options.cteVariable === true
                  ? { kind: 'instantaneous' }
                  : { kind: 'secant', referenceTemperature: { value: 20, unit: 'degC' } },
            },
          }),
    }).document;
  let edgeId: string | undefined;
  if (options.edgeSupport !== undefined && options.edgeSupport !== 'none') {
    const kind = { symmetry: 'symmetry', roller: 'displacement', fixed: 'fixed', pinned: 'pinned', roller_wrong_dof: 'displacement' }[
      options.edgeSupport
    ];
    const added = execute(doc, 'add_fea_constraint', {
      analysisId: bar.analysisId,
      name: 'edge',
      kind,
      ...(kind === 'displacement' ? { dofs: { [options.edgeSupport === 'roller' ? normalDof(options) : otherDof(options)]: 0 } } : {}),
      target: { entityId: bar.boxId, facesNear: [[1, 0.5, 0.5]] },
    });
    doc = added.document;
    edgeId = added.affected[0];
  }
  if (options.ghostThickness === true) doc = withGhostThickness(doc, bar.analysisId, bar.boxId);
  const material = { E: 210000, nu: 0.3, state: 'plane_stress' as const };
  const sigma = 50;
  const mechanical: Disp = options.mechanical === false ? () => [0, 0] : westergaardDisplacement(sigma, 1, material);
  const grid = seamedGrid({
    type: 'CPS8',
    cells: 10,
    half: 0.5,
    displacement: (x, y, side) => {
      const [ux, uy] = mechanical(x, y, side);
      const [tx, ty] = options.freeExpansion === true ? freeExpansion(options.thermal, x, y) : [0, 0];
      return [ux + tx, uy + ty];
    },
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
    nodeSets: nodeSetsOf(doc, bar.analysisId, grid, options, edgeId),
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
  return { doc, ctx, analysisId: bar.analysisId, exactK: options.mechanical === false ? 0 : sigma * Math.sqrt(Math.PI * 0.001) };
}

const ALPHA = 12e-6;
/** Dof normal to the (axis-aligned) crack line of the grid: uy when the line is the x axis, else ux. */
const normalDof = (options: FeKOptions): 'ux' | 'uy' => (Math.abs(Math.sin(options.grid?.angle ?? 0)) < 0.5 ? 'uy' : 'ux');
const otherDof = (options: FeKOptions): 'ux' | 'uy' => (normalDof(options) === 'uy' ? 'ux' : 'uy');
/** Free expansion of the temperature field: uniform alpha dT (x, y); linear gradient G x: alpha G (x^2 / 2 - y^2 / 2, x y) (compatible, stress-free). */
function freeExpansion(kind: FeKOptions['thermal'], x: number, y: number): readonly [number, number] {
  if (kind === 'uniform') return [ALPHA * 100 * x, ALPHA * 100 * y];
  if (kind === 'expression') return [ALPHA * 100 * ((x * x) / 2 - (y * y) / 2), ALPHA * 100 * x * y];
  return [0, 0];
}

const SOURCE = { citation: 'synthetic test fixture' };
const sourced = { variables: [], validity: [], basis: 'typical', source: SOURCE };

/** Steel with a constant CTE when the analysis is thermal, and an elastic + J2 default set when `plastic`. */
function withMaterialLaws(doc: CadDocument, options: FeKOptions): CadDocument {
  let next = doc;
  if (options.thermal !== undefined && options.noCte !== true)
    for (const direction of options.directionalCte === true ? (['1', '2', '3'] as const) : [undefined])
      next = execute(next, 'define_property_model', {
        material: 'steel',
        model: {
          id: direction === undefined ? 'cte' : `cte${direction}`,
          property: 'cte',
          unit: '1/K',
          form:
            options.cteVariable === true
              ? {
                  kind: 'table1d',
                  variable: 'T',
                  interpolation: 'linear',
                  points: [
                    [273.15, 10e-6],
                    [473.15, 14e-6],
                  ],
                }
              : { kind: 'constant', value: ALPHA },
          ...(direction === undefined ? {} : { direction }),
          ...sourced,
          ...(options.cteUnverified === true ? { basis: 'unspecified' } : {}),
          ...(options.cteValidityK === undefined
            ? {}
            : { variables: [{ variable: 'T', unit: 'K' }], validity: [{ variable: 'T', unit: 'K', data: [...options.cteValidityK] }] }),
          ...(options.cteVariable === true
            ? { variables: [{ variable: 'T', unit: 'K' }], validity: [{ variable: 'T', unit: 'K', data: [273.15, 473.15] }] }
            : {}),
        },
      }).document;
  if (options.plastic === true) {
    const validity = [{ variable: 'T', unit: 'K', data: [293, 293] }];
    const add = (id: string, model: Record<string, unknown>, extra: unknown[] = []): void => {
      next = execute(next, 'add_material_model', {
        material: 'steel',
        id,
        model,
        validity: [...validity, ...extra],
        basis: 'A',
        source: SOURCE,
      }).document;
    };
    add('elasticv', { kind: 'elastic_isotropic', E: { value: 210, unit: 'GPa' }, nu: { value: 0.3, unit: '1' } });
    add(
      'j2',
      { kind: 'j2_plasticity', isotropic: { kind: 'perfect', yieldStress: { value: 100, unit: 'MPa' } }, kinematic: { kind: 'none' } },
      [{ variable: 'equivalentPlasticStrain', unit: '1', data: [0, 0.001] }],
    );
    next = execute(next, 'define_constitutive_set', {
      material: 'steel',
      set: { id: 'nl', elastic: 'elasticv', plastic: 'j2' },
      makeDefault: true,
    }).document;
  }
  return next;
}

/** Distance (mesh units) of the supports from the tip when not stated: outside every ring. */
const FAR_RADIUS = 0.7;

/** A node id of the node set that is not in the 2D mesh (e.g. a node of a solid part). */
const FOREIGN_NODE = 999999;

const nodeNear = (grid: PlaneModel, radius: number): number[] => {
  let best: [number, number] = [-1, Infinity];
  for (const [id, [x, y]] of grid.coords) {
    const gap = Math.abs(Math.hypot(x, y) - radius);
    if (gap < best[1]) best = [id, gap];
  }
  return [best[0]];
};

function nodeSetsOf(
  doc: CadDocument,
  analysisId: string,
  grid: PlaneModel,
  options: FeKOptions,
  edgeId: string | undefined,
): Record<string, number[]> {
  const analysisCase = doc.analysis?.cases[analysisId];
  const sets: Record<string, number[]> = {};
  const loadId = analysisCase?.loadOrder[0];
  if (loadId !== undefined && options.loadRadius !== undefined) sets[`L_${loadId}`] = [...nodeNear(grid, options.loadRadius), FOREIGN_NODE];
  analysisCase?.constraintOrder.forEach((supportId, index) => {
    if (supportId === edgeId) {
      const angle = options.grid?.angle ?? 0;
      const local = ([x, y]: readonly [number, number]): readonly [number, number] => [
        Math.cos(angle) * x + Math.sin(angle) * y,
        -Math.sin(angle) * x + Math.cos(angle) * y,
      ];
      sets[`C_${supportId}`] = [...grid.coords]
        .filter(([, point]) => Math.abs(local(point)[1]) < 1e-9 && local(point)[0] > -1e-9)
        .map(([id]) => id);
      return;
    }
    sets[`C_${supportId}`] = nodeNear(grid, index === 0 ? (options.supportRadius ?? FAR_RADIUS) : FAR_RADIUS);
  });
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
