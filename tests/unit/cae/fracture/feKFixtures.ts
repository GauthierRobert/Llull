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
import type { OrthotropicConstants } from '@core/model/materialLaws/elastic';
import { outOfPlaneCoupling } from '@cae/fracture/orthotropicPlane';
import { mechanicalField, withOrthotropicSet } from './feKOrthotropic';
import { seamedGrid, type Disp, type GridOptions } from './ringFixtures';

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
  readonly blockType?: 'C3D4' | 'CPS8' | 'CPE3' | 'CPE4' | 'CPE6' | 'CPE8';
  /** plane_strain: CPE blocks and the plane-strain Westergaard field / thermal eigenstrain (default plane stress, CPS blocks). */
  readonly state?: 'plane_strain';
  /** Entity the mesh block claims (default: the analysed box). */
  readonly blockEntity?: string;
  /** Analysis unit system (default N-mm-t-s): the mesh and displacements are scaled, the physical field is the same. */
  readonly unitSystem?: 'N-mm-t-s' | 'N-m-kg-s' | 'lbf-in-slinch-s';
  /** Elements right of x = 0.2 mm go to a second block of an entity without material. */
  readonly twoBlocks?: boolean;
  /** twoBlocks: element type of the second block (default: the first block's). */
  readonly secondBlockType?: 'CPS8' | 'CPE8';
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
  readonly thermal?: 'uniform' | 'cooled' | 'reference' | 'expression' | 'unset';
  /** thermal only: the steel has no CTE model. */
  readonly noCte?: boolean;
  /** thermal only: three directional (orthotropic) CTE models instead of one isotropic. */
  readonly directionalCte?: boolean;
  /** thermal only: directional CTE (1/K) along material directions 1, 2, 3 (implies directionalCte). */
  readonly alphas?: readonly [number, number, number];
  /** thermal only: material direction 1 at this angle (degrees) from +x, through set_material_orientation (default: document axes). */
  readonly materialAngleDeg?: number;
  /** thermal only: E of the default constitutive set falls from 200 to 180 GPa over 200..600 K (a tabulated *ELASTIC in the deck). */
  readonly tabulatedE?: boolean;
  /** thermal only: leave an elastic property model on direction 1 (an orthotropic stiffness). */
  readonly directionalStiffness?: boolean;
  /** The default constitutive set is this elastic_orthotropic law (MPa); the mechanical field is its Sih-Paris-Irwin near-tip field, K_I = sigma sqrt(pi a) and K_II = `orthotropicKII`. */
  readonly orthotropic?: OrthotropicConstants;
  /** Material axes (document frame) recorded with set_material_orientation instead of the ones of `materialAngleDeg` (e.g. out of the model plane). */
  readonly materialAxes?: { readonly axis1: readonly [number, number, number]; readonly axis2: readonly [number, number, number] };
  /** Rotate the analysed box about z by this angle (degrees) before the analysis is hashed: a rotated part without an orientation. */
  readonly rotatePartDeg?: number;
  /** orthotropic only: K_II (MPa sqrt(mm), default 0) of the near-tip field. */
  readonly orthotropicKII?: number;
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
        options.thermal === 'uniform' || options.thermal === 'reference' || options.thermal === 'cooled'
          ? { kind: 'uniform', value: { value: { uniform: 120, cooled: 5, reference: 20 }[options.thermal], unit: 'degC' } }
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
  if (options.materialAngleDeg !== undefined) {
    const psi = (options.materialAngleDeg * Math.PI) / 180;
    doc = execute(doc, 'set_material_orientation', {
      analysisId: bar.analysisId,
      entityId: bar.boxId,
      axis1: options.materialAxes?.axis1 ?? [Math.cos(psi), Math.sin(psi), 0],
      axis2: options.materialAxes?.axis2 ?? [-Math.sin(psi), Math.cos(psi), 0],
    }).document;
  }
  if (options.rotatePartDeg !== undefined)
    doc = execute(doc, 'rotate_entity', { id: bar.boxId, delta: [0, 0, (options.rotatePartDeg * Math.PI) / 180] }).document;
  if (options.ghostThickness === true) doc = withGhostThickness(doc, bar.analysisId, bar.boxId);
  const material = { E: 210000, nu: 0.3, state: options.state ?? ('plane_stress' as const) };
  const sigma = 50;
  const mechanical: Disp = options.mechanical === false ? () => [0, 0] : mechanicalField(options, sigma, material);
  const grid = seamedGrid({
    type: 'CPS8',
    cells: 10,
    half: 0.5,
    displacement: (x, y, side) => {
      const [ux, uy] = mechanical(x, y, side);
      const [tx, ty] = options.freeExpansion === true ? freeExpansion(options, x, y) : [0, 0];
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
/** In-plane thermal strain tensor [A11, A22, A12] per kelvin of the fixture CTE (material direction 1 at `materialAngleDeg`). */
function expansionTensor(options: FeKOptions): readonly [number, number, number] {
  const [a1, a2, a3] = options.alphas ?? [ALPHA, ALPHA, ALPHA];
  const factor = options.cteVariable === true ? (options.thermal === 'cooled' ? COOLED_FACTOR : VARIABLE_UNIFORM_FACTOR) : 1;
  const psi = ((options.materialAngleDeg ?? 0) * Math.PI) / 180;
  const [c2, s2, cs] = [Math.cos(psi) ** 2, Math.sin(psi) ** 2, Math.sin(psi) * Math.cos(psi)];
  // plane strain: the in-plane eigenstrain also carries nu alpha_3 on both normal components (E 210 GPa, nu 0.3)
  const restrained = options.state === 'plane_strain' ? 0.3 * factor * a3 : 0;
  if (options.orthotropic !== undefined && options.state === 'plane_strain') {
    // eps*_p = eps_th,p + R diag(k1, k2) R^T alpha_3 dT with k_i = -a_i3 / a33
    const [k1, k2] = outOfPlaneCoupling(options.orthotropic);
    return [
      factor * (a1 * c2 + a2 * s2 + (k1 * c2 + k2 * s2) * a3),
      factor * (a1 * s2 + a2 * c2 + (k1 * s2 + k2 * c2) * a3),
      factor * ((a1 - a2) * cs + (k1 - k2) * cs * a3),
    ];
  }
  return [factor * (a1 * c2 + a2 * s2) + restrained, factor * (a1 * s2 + a2 * c2) + restrained, factor * (a1 - a2) * cs];
}
/** Secant (about 20 degC, instantaneous basis) of the rising CTE at 120 degC over the constant 12e-6: 11.4e-6 / 12e-6. */
const VARIABLE_UNIFORM_FACTOR = 11.4e-6 / ALPHA;
/** Same at 5 degC (a cooling of 15 K): 10.25e-6 / 12e-6. */
const COOLED_FACTOR = 10.25e-6 / ALPHA;
/** Dof normal to the (axis-aligned) crack line of the grid: uy when the line is the x axis, else ux. */
const normalDof = (options: FeKOptions): 'ux' | 'uy' => (Math.abs(Math.sin(options.grid?.angle ?? 0)) < 0.5 ? 'uy' : 'ux');
const otherDof = (options: FeKOptions): 'ux' | 'uy' => (normalDof(options) === 'uy' ? 'ux' : 'uy');
/** Free expansion of the temperature field: uniform dT = 100 K: A dT (x, y); linear gradient G = 100 K/mm: G (A11 x^2 / 2 - A22 y^2 / 2, A22 x y + A12 x^2) (compatible, stress-free). */
function freeExpansion(options: FeKOptions, x: number, y: number): readonly [number, number] {
  const [a11, a22, a12] = expansionTensor(options);
  if (options.thermal === 'uniform') return [100 * (a11 * x + a12 * y), 100 * (a12 * x + a22 * y)];
  if (options.thermal === 'cooled') return [-15 * (a11 * x + a12 * y), -15 * (a12 * x + a22 * y)];
  if (options.thermal === 'expression') return [100 * ((a11 * x * x) / 2 - (a22 * y * y) / 2), 100 * (a22 * x * y + a12 * x * x)];
  return [0, 0];
}

const SOURCE = { citation: 'synthetic test fixture' };
const sourced = { variables: [], validity: [], basis: 'typical', source: SOURCE };

/** Steel with a constant CTE when the analysis is thermal, and an elastic + J2 default set when `plastic`. */
function withMaterialLaws(doc: CadDocument, options: FeKOptions): CadDocument {
  let next = doc;
  if (options.thermal !== undefined && options.noCte !== true)
    for (const direction of options.directionalCte === true || options.alphas !== undefined ? (['1', '2', '3'] as const) : [undefined]) {
      const directional = (options.alphas?.[Number(direction ?? '1') - 1] ?? ALPHA) / ALPHA;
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
                    [273.15, 10e-6 * directional],
                    [473.15, 14e-6 * directional],
                  ],
                }
              : { kind: 'constant', value: options.alphas?.[Number(direction ?? '1') - 1] ?? ALPHA },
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
    }
  if (options.orthotropic !== undefined) next = withOrthotropicSet(next, options.orthotropic);
  if (options.directionalStiffness === true && options.thermal !== undefined)
    next = execute(next, 'define_property_model', {
      material: 'steel',
      model: { id: 'E1', property: 'E', unit: 'GPa', form: { kind: 'constant', value: 200 }, direction: '1', ...sourced },
    }).document;
  if (options.tabulatedE === true && options.thermal !== undefined) {
    next = execute(next, 'define_property_model', {
      material: 'steel',
      model: {
        id: 'Etab',
        property: 'E',
        unit: 'GPa',
        form: {
          kind: 'table1d',
          variable: 'T',
          interpolation: 'linear',
          points: [
            [200, 200],
            [600, 180],
          ],
        },
        ...sourced,
        variables: [{ variable: 'T', unit: 'K' }],
        validity: [{ variable: 'T', unit: 'K', data: [200, 600] }],
      },
    }).document;
    next = execute(next, 'add_material_model', {
      material: 'steel',
      id: 'elasticT',
      model: { kind: 'elastic_isotropic', E: { propertyModelId: 'Etab' }, nu: { value: 0.3, unit: '1' } },
      validity: [{ variable: 'T', unit: 'K', data: [200, 600] }],
      basis: 'A',
      source: SOURCE,
    }).document;
    next = execute(next, 'define_constitutive_set', {
      material: 'steel',
      set: { id: 'tab', elastic: 'elasticT' },
      makeDefault: true,
    }).document;
  }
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

const PLANE_STRAIN_TYPE = { CPS3: 'CPE3', CPS4: 'CPE4', CPS6: 'CPE6', CPS8: 'CPE8' } as const;

function blocksOf(grid: PlaneModel, options: FeKOptions, boxId: string): FeMeshArtifact['blocks'] {
  const type = options.blockType ?? (options.state === 'plane_strain' ? PLANE_STRAIN_TYPE[options.grid?.type ?? 'CPS8'] : 'CPS8');
  const rows = grid.elements.map((element, index) => ({ row: [index + 1, ...element.nodes], x: centreX(grid, element.nodes) }));
  const entityId = options.blockEntity ?? boxId;
  if (options.twoBlocks !== true) return [{ type, entityId, elements: rows.map((entry) => entry.row) }];
  return [
    { type, entityId, elements: rows.filter((entry) => entry.x <= 0.2).map((entry) => entry.row) },
    { type: options.secondBlockType ?? type, entityId: 'ghost', elements: rows.filter((entry) => entry.x > 0.2).map((entry) => entry.row) },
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
