/** PHY-16 M3 fixtures: a solved nonlinear_static strip (form step = rotation control, release step = load control) with synthetic circular-arc displacements. */
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { ExecutionContext } from '@core/commands/types';
import type { FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { analysisInputHash } from '@cae/hash/inputHash';
import { caseOf, withCase } from '@cae/shared/access';
import { meshSummary, resultsSummary } from '@cae/results/summary';
import { hashOf, mustRun, portOf } from '../deckFixtures';
import { nonlinearBar, step } from '../nonlinear/support';

/** Strip x in [0, 2], y in {0, 0.5, 1}, z in {0, 1}: node id = 1 + i + 9 j + 27 k, 9 columns (i = 0..8, dx = 0.25). */
const COLUMNS = 9;
const ids = (i: number, j: number, k: number): number => 1 + i + COLUMNS * j + COLUMNS * 3 * k;

const nodes: [number, number, number, number][] = [];
for (let k = 0; k < 2; k += 1)
  for (let j = 0; j < 3; j += 1) for (let i = 0; i < COLUMNS; i += 1) nodes.push([ids(i, j, k), i * 0.25, j * 0.5, k]);

const elements: number[][] = [];
for (let j = 0; j < 2; j += 1)
  for (let i = 0; i < COLUMNS - 1; i += 1)
    elements.push([elements.length + 1, ids(i, j, 0), ids(i + 1, j, 0), ids(i + 1, j + 1, 0), ids(i, j, 1)]);

const column = (i: number): number[] => [0, 1, 2].flatMap((j) => [0, 1].map((k) => ids(i, j, k)));

export interface BentStrip {
  readonly doc: CadDocument;
  readonly analysisId: string;
  readonly boxId: string;
  readonly formStep: string;
  readonly releaseStep: string;
  readonly ctx: ExecutionContext;
  readonly mesh: FeMeshArtifact;
}

/** Deformed position of the strip node at (x, y) bent to a circle: the mid-surface y = 0.5 gets radius `radius`, centre (0, 0.5 + radius), arc length x kept; fibres at other y keep their offset. */
function bent(x: number, y: number, radius: number): [number, number] {
  if (!Number.isFinite(radius)) return [x, y];
  const angle = x / radius;
  const r = radius - (y - 0.5);
  return [r * Math.sin(angle), 0.5 + radius - r * Math.cos(angle)];
}

export interface BentOptions {
  readonly formedRadius: number;
  readonly releasedRadius: number;
  /** Deform the released fibre away from a circle (not pure bending). */
  readonly kink?: number;
  /** Leave the release increment out of the results (a CalculiX step that wrote nothing). */
  readonly withoutRelease?: boolean;
  readonly nlgeom?: boolean;
  readonly releaseControl?: Record<string, unknown>;
  /** Control of the form step instead of the rotation one. */
  readonly formControl?: Record<string, unknown>;
  /** Node whose displacement is missing from the release increment. */
  readonly dropNode?: number;
  /** Document length unit (default mm, the unit of the analysis). */
  readonly units?: 'cm';
  /** Idealization of the strip part. */
  readonly partKind?: 'plane_strain' | 'plane_stress';
  /**
   * A punch stroke instead of the rotation: a displacement step on a punch part, contact pairs strip-punch and strip-die (surface_to_surface), each active in the
   * form step and, as stated, in the release step.
   */
  readonly tools?: {
    readonly punchActiveInRelease: boolean;
    readonly dieActiveInRelease: boolean;
    /** What pushes the punch: a displacement step (default), a case-level non-zero displacement constraint (the form step is then a load step), or nothing (the strip rotation of the default form step). */
    readonly drive?: 'displacement' | 'constraint' | 'rotation' | 'load';
  };
}

/** The nonlinear bar of the nonlinear fixtures with a rotation step and a release step, a hand-built mesh and results (DISP of every node at the end of each step), recorded through the commands. */
export function bentStrip(options: BentOptions): BentStrip {
  const base = nonlinearBar();
  const increments = { initialIncrement: 0.1, minIncrement: 0.001, maxIncrement: 0.25, maxIncrements: 50 };
  let doc = mustRun(base.doc, 'set_nonlinear_controls', {
    analysisId: base.analysisId,
    nlgeom: options.nlgeom ?? true,
    outputIncrements: 'all',
  });
  const toolId = (position: number): string => {
    const box = step(doc, 'add_box', { size: [1, 1, 1], position: [position, 0, 0], anchor: 'min' });
    doc = step(box.doc, 'set_part_idealization', { analysisId: base.analysisId, entityId: box.id, idealization: 'solid' }).doc;
    return box.id;
  };
  const [punch, die] = options.tools === undefined ? ['', ''] : [toolId(10), toolId(20)];
  const drive = options.tools?.drive ?? 'displacement';
  if (drive === 'constraint')
    doc = step(doc, 'add_fea_constraint', {
      analysisId: base.analysisId,
      name: 'punch held down',
      kind: 'displacement',
      dofs: { uy: -1 },
      target: { entityId: punch, facesNear: [[10.5, 0.5, 0.5]] },
    }).doc;
  if (drive === 'load')
    doc = step(doc, 'add_fea_load', {
      analysisId: base.analysisId,
      name: 'punch pressure',
      kind: 'pressure',
      loadCase: 'PUNCH',
      magnitude: 1,
      target: { entityId: punch, facesNear: [[10.5, 0.5, 0.5]] },
    }).doc;
  const form = step(doc, 'add_analysis_step', {
    analysisId: base.analysisId,
    name: 'bend',
    multipliers: drive === 'load' ? { PUNCH: 1 } : {},
    control: options.formControl ??
      (options.tools === undefined || drive === 'rotation'
        ? undefined
        : drive === 'constraint' || drive === 'load'
          ? { kind: 'load', ...increments }
          : { kind: 'displacement', target: { entityId: punch, facesNear: [[10.5, 0.5, 0.5]] }, dof: 'uy', value: -1, ...increments }) ?? {
        kind: 'rotation',
        target: { entityId: base.boxId, facesNear: [[2, 0.5, 0.5]] },
        axisPoint: [0, 0, 0],
        axis: [0, 0, 1],
        angleDeg: 28.6,
        ...increments,
      },
  });
  const release = step(form.doc, 'add_analysis_step', {
    analysisId: base.analysisId,
    name: 'release',
    multipliers: drive === 'load' ? { PUNCH: 0 } : {},
    control: options.releaseControl ?? { kind: 'load', ...increments },
  });
  doc = release.doc;
  if (options.tools !== undefined)
    for (const [name, tool, active] of [
      ['strip-punch', punch, options.tools.punchActiveInRelease],
      ['strip-die', die, options.tools.dieActiveInRelease],
    ] as const)
      doc = step(doc, 'add_contact_pair', {
        analysisId: base.analysisId,
        name,
        formulation: 'surface_to_surface',
        behaviour: { kind: 'linear', slope: 1e6 },
        slave: { entityId: base.boxId, facesNear: [[1, 0.5, 0.5]] },
        master: { entityId: tool, facesNear: [[tool === punch ? 10.5 : 20.5, 0.5, 0.5]] },
        activeSteps: active ? [form.id, release.id] : [form.id],
      }).doc;
  const analysis = caseOf(doc, base.analysisId);
  if (options.partKind !== undefined && analysis !== undefined)
    doc = withCase(doc, {
      ...analysis,
      parts: { ...analysis.parts, [base.boxId]: { kind: options.partKind, thickness: 1 } },
    } as typeof analysis);
  if (options.units !== undefined) doc = { ...doc, units: options.units };
  const mesh: FeMeshArtifact = {
    kind: 'fe_mesh',
    unitSystem: 'N-mm-t-s',
    mesher: 'test',
    mesherVersion: '1',
    inputHash: analysisInputHash(doc, base.analysisId, 'mesh'),
    nodes,
    blocks: [{ type: 'C3D4', entityId: base.boxId, elements }],
    nodeSets: {
      [`C_${base.constraints['x0']}`]: column(0),
      [`C_${base.constraints['nodeA']}`]: [ids(0, 0, 0)],
      [`C_${base.constraints['nodeB']}`]: [ids(0, 2, 0)],
      ...(options.formControl === undefined && (options.tools === undefined || drive === 'rotation')
        ? { [`S_${form.id}`]: column(COLUMNS - 1) }
        : {}),
    },
    faceSets: {},
    targets: {},
  };
  const displacements = (radius: number, kink: number): Record<string, number[]> =>
    Object.fromEntries(
      nodes.map(([id, x, y]) => {
        const [bx, by] = bent(x, y, radius);
        const bump = kink * Math.sin((Math.PI * x) / 2) * (y === 0.5 ? 1 : 0);
        return [String(id), [bx - x, by + bump - y, 0]];
      }),
    );
  const field = (radius: number, kink = 0): FeResultsArtifact['steps'][number]['fields'] => ({
    DISP: { components: ['D1', 'D2', 'D3'], values: displacements(radius, kink) },
  });
  const releasedField = field(options.releasedRadius, options.kink ?? 0);
  const released =
    options.dropNode === undefined
      ? releasedField
      : {
          DISP: {
            components: ['D1', 'D2', 'D3'],
            values: Object.fromEntries(
              Object.entries(releasedField['DISP']?.values ?? {}).filter(([id]) => id !== String(options.dropNode)),
            ),
          },
        };
  const results: FeResultsArtifact = {
    kind: 'fe_results',
    meshHash: hashOf(mesh),
    inputHash: analysisInputHash(doc, base.analysisId, 'full'),
    solver: 'CalculiX',
    solverVersion: '2.21',
    steps: [
      { step: 1, time: 1, fields: field(options.formedRadius) },
      ...(options.withoutRelease === true ? [] : [{ step: 2, time: 2, fields: released }]),
    ],
  };
  const ctx: ExecutionContext = { ...defaultContext(), feaArtifacts: portOf(mesh, results) };
  const meshed = execute(doc, 'record_fe_mesh', { analysisId: base.analysisId, summary: meshSummary(mesh, hashOf(mesh)) }, ctx);
  if (meshed.rejected === true) throw new Error(meshed.summary);
  const summary = resultsSummary(meshed.document, base.analysisId, mesh, results, hashOf(results));
  const solved = execute(meshed.document, 'record_fea_results', { analysisId: base.analysisId, summary }, ctx);
  if (solved.rejected === true) throw new Error(solved.summary);
  return { doc: solved.document, analysisId: base.analysisId, boxId: base.boxId, formStep: form.id, releaseStep: release.id, ctx, mesh };
}
