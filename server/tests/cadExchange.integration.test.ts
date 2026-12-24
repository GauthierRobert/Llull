/**
 * Real CAD-exchange round trips. Code exchange through the Python bridge (CadQuery / build123d on OpenCascade): the generated code is run and
 * its live solids (names, colours, bounding boxes) are compared with llull's, and its trace rebuilds the history (import_code). Skipped when
 * the configured python has no CadQuery (CI); build123d tests additionally need LLULL_TEST_BUILD123D_PYTHON=<python with build123d>.
 * STEP exchange runs on the native kernel (LC2): export_step -> tessellate_step keeps one body per solid, names, colours and placement;
 * skipped without the `llull-kernel` binary.
 *
 *   LLULL_TEST_BUILD123D_PYTHON=/path/to/venv/bin/python npx vitest run tests/cadExchange.integration.test.ts
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createEmptyDocument, type CadDocument, type Entity } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { setGeometryKernel } from '@core/geometry/kernel';
import { entityToTriangles } from '@core/geometry/entityTriangles';
import type { PythonBackend } from '@core/codegen/pythonRuntime';
import { defaultContext } from '@core/commands/context';
import type { ExecutionContext } from '@core/commands/types';
import { exportStepFile } from '@protocol/index';
import { installGeometryKernel } from '../src/kernel/geometryKernel';
import { createPythonExchangePort } from '../src/exchange/pythonExchange';
import { BRIDGE_SCRIPT, BUILD123D_PYTHON, CADQUERY_PYTHON, probePython } from './exchangeTestSupport';
import { describeNative, liveKernels } from './kernelTestSupport';
import { requireTool } from '../../tests/requireTool';

const cadqueryProbe = probePython(CADQUERY_PYTHON);
const build123dProbe = BUILD123D_PYTHON === undefined ? null : probePython(BUILD123D_PYTHON);
const hasCadQuery = cadqueryProbe.cadquery !== null;
const hasBuild123d = build123dProbe?.build123d != null;

const port = createPythonExchangePort({
  python: CADQUERY_PYTHON,
  build123dPython: BUILD123D_PYTHON ?? CADQUERY_PYTHON,
  timeoutMs: 120_000,
  bridgeScript: BRIDGE_SCRIPT,
});

// Fixture model

type Vec3 = readonly [number, number, number];
interface Box3 {
  readonly min: Vec3;
  readonly max: Vec3;
}

const PROFILE_RING = [
  [10, 0],
  [20, 0],
  [20, 15],
  [10, 15],
];

/** [name, command, params, curved] — every solid gets a unique name so STEP bodies can be matched. */
const PRIMITIVES: ReadonlyArray<readonly [string, string, Record<string, unknown>]> = [
  ['Cylinder', 'add_cylinder', { radius: 8, height: 30, position: [100, 0, 15] }],
  ['Cone', 'add_cone', { radius: 10, height: 20, position: [60, 0, 0], rotation: [0.2, 0.4, 0.1] }],
  ['Torus', 'add_torus', { ringRadius: 15, tubeRadius: 4, position: [-60, 0, 10], rotation: [0.5, 0, 0] }],
  ['Wedge', 'add_wedge', { size: [20, 10, 15], position: [0, 50, 0] }],
  ['Pyramid', 'add_pyramid', { baseWidth: 12, baseDepth: 8, height: 20, position: [0, -50, 0] }],
  ['Sphere', 'add_sphere', { radius: 7, position: [-100, 20, 7] }],
  [
    'Extrusion',
    'extrude_profile',
    {
      profile: [
        [0, 0],
        [30, 0],
        [30, 10],
        [10, 25],
        [0, 10],
      ],
      depth: 12,
      position: [5, 5, 5],
    },
  ],
  ['Revolve Y quarter', 'revolve_profile', { profile: PROFILE_RING, axis: 'y', angle: Math.PI / 2, position: [30, 30, 30] }],
  ['Revolve X quarter', 'revolve_profile', { profile: PROFILE_RING, axis: 'x', angle: Math.PI / 2, position: [-30, 30, 30] }],
  ['Revolve Z half', 'revolve_profile', { profile: PROFILE_RING, axis: 'z', angle: Math.PI, position: [30, -30, 0] }],
  ['Revolve Y full', 'revolve_profile', { profile: PROFILE_RING, axis: 'y', position: [70, 40, 0] }],
  ['Rotated box', 'add_box', { size: [10, 20, 30], position: [10, 70, 5], rotation: [0.3, 0.5, 0.7] }],
  ['Rotated wedge', 'add_wedge', { size: [20, 10, 15], position: [-20, 70, 5], rotation: [0.3, 0.5, 0.7] }],
  ['Rotated pyramid', 'add_pyramid', { baseWidth: 12, baseDepth: 8, height: 20, position: [40, 70, 5], rotation: [0.3, 0.5, 0.7] }],
];

const alias = (name: string): string => name.replace(/[^A-Za-z0-9]/g, '');

function fixtureActions(): unknown[] {
  const actions: unknown[] = [
    { command: 'set_parameter', params: { name: 'width', expression: '80' } },
    { command: 'set_parameter', params: { name: 'thickness', expression: 'width / 10' } },
    { command: 'add_box', as: 'plate', params: { size: ['=width', 40, '=thickness'], position: [0, 0, '=thickness / 2'] } },
    { command: 'add_cylinder', as: 'hole', params: { radius: 6, height: 30, position: [40, 20, 4] } },
    { command: 'boolean', as: 'cut', params: { op: 'subtract', a: '$plate', b: '$hole' } },
    { command: 'set_entity_name', params: { id: '$cut', name: 'Base plate' } },
  ];
  for (const [name, command, params] of PRIMITIVES) {
    actions.push({ command, as: alias(name), params: { ...params, color: '#336699' } });
    actions.push({ command: 'set_entity_name', params: { id: `$${alias(name)}`, name } });
  }
  return actions;
}

function buildFixture(): CadDocument {
  const result = execute(createEmptyDocument(), 'build_project', { actions: fixtureActions() });
  if (result.affected.length === 0) throw new Error(`fixture failed: ${result.summary}`);
  return result.document;
}

function solidsByName(doc: CadDocument): Map<string, Entity> {
  const byName = new Map<string, Entity>();
  for (const entity of Object.values(doc.entities)) {
    if (entity.name !== undefined) byName.set(entity.name, entity);
  }
  return byName;
}

function boxOf(points: ReadonlyArray<Vec3>): Box3 {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const p of points) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis]!, p[axis]!);
      max[axis] = Math.max(max[axis]!, p[axis]!);
    }
  }
  return { min, max };
}

function llullBox(entity: Entity, doc: CadDocument): Box3 {
  return boxOf(entityToTriangles(entity, doc).flatMap((triangle) => [...triangle]));
}

function stepBox(positions: readonly number[]): Box3 {
  const points: Vec3[] = [];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    points.push([positions[i]!, positions[i + 1]!, positions[i + 2]!]);
  }
  return boxOf(points);
}

function maxDeviation(a: Box3, b: Box3): number {
  let worst = 0;
  for (let axis = 0; axis < 3; axis++) {
    worst = Math.max(worst, Math.abs(a.min[axis]! - b.min[axis]!), Math.abs(a.max[axis]! - b.max[axis]!));
  }
  return worst;
}

function sizeOf(box: Box3): number {
  return Math.max(...[0, 1, 2].map((axis) => box.max[axis]! - box.min[axis]!));
}

interface StepBody {
  name?: string;
  color?: string;
  positions: number[];
}

/** One live solid of a generated script: its name, colour and exact bounding box. */
interface LiveSolid {
  name: string | null;
  color: string | null;
  box: [Vec3, Vec3];
}

/** Runs a generated script and prints every live solid (LLULL_LIVE, document order) with its name, colour and bounding box. */
const LIVE_DRIVER = `
import sys, json
namespace = {"__name__": "llull_script"}
exec(compile(open(sys.argv[1], encoding="utf8").read(), sys.argv[1], "exec"), namespace)


def box(shape):
    if hasattr(shape, "BoundingBox"):
        b = shape.BoundingBox()
        return [[b.xmin, b.ymin, b.zmin], [b.xmax, b.ymax, b.zmax]]
    b = shape.bounding_box()
    return [[b.min.X, b.min.Y, b.min.Z], [b.max.X, b.max.Y, b.max.Z]]


print(json.dumps([{"name": s.name, "color": s.color, "box": box(s.shape)} for s in namespace["LLULL_LIVE"].values()]))
`;

function liveSolids(source: string, language: PythonBackend): LiveSolid[] {
  const python = language === 'build123d' ? (BUILD123D_PYTHON ?? CADQUERY_PYTHON) : CADQUERY_PYTHON;
  const dir = mkdtempSync(path.join(tmpdir(), 'llull-live-'));
  try {
    const script = path.join(dir, 'model.py');
    writeFileSync(script, source, 'utf8');
    const run = spawnSync(python, ['-c', LIVE_DRIVER, script], { encoding: 'utf8', timeout: 240_000, maxBuffer: 64 * 1024 * 1024 });
    if (run.status !== 0) throw new Error(`generated code failed: ${run.stderr.slice(-2500)}`);
    return JSON.parse(run.stdout.trim().split(/\r?\n/).pop() as string) as LiveSolid[];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function exportedCode(doc: CadDocument, language: PythonBackend): string {
  const result = execute(doc, 'export_code', { language, name: 'model' });
  const text = (result.data as { text?: string } | undefined)?.text;
  if (text === undefined) throw new Error(result.summary);
  return text;
}

const deviationTable: Array<{ language: string; name: string; deviation: number; tolerance: number }> = [];

/** Every named llull solid against the box of the body / solid of the same name, within 3 % of its size. */
function expectBoxesMatch(doc: CadDocument, label: string, boxOfName: (name: string) => Box3 | undefined): void {
  for (const [name, entity] of solidsByName(doc)) {
    const actual = boxOfName(name);
    expect(actual, `${label} "${name}"`).toBeDefined();
    const expected = llullBox(entity, doc);
    const deviation = maxDeviation(expected, actual!);
    const tolerance = 0.03 * sizeOf(expected) + 1e-3;
    deviationTable.push({ language: label, name, deviation, tolerance });
    expect(deviation, `${name}: llull ${JSON.stringify(expected)} vs ${label} ${JSON.stringify(actual)}`).toBeLessThanOrEqual(tolerance);
  }
}

// Suites

function describeLanguage(language: PythonBackend, enabled: boolean): void {
  describe.skipIf(requireTool('python', enabled))(`${language} code exchange against the real library`, () => {
    let doc: CadDocument;
    let solids: LiveSolid[];

    beforeAll(async () => {
      expect(await installGeometryKernel()).toBe(true);
      doc = buildFixture();
      solids = liveSolids(exportedCode(doc, language), language);
    }, 180_000);

    it('builds one live solid per llull solid', () => {
      const solidCount = Object.values(doc.entities).filter((e) => e.name !== undefined).length;
      expect(solidCount).toBe(PRIMITIVES.length + 1);
      expect(solids).toHaveLength(solidCount);
    });

    it('rebuilds an editable parametric history from the generated code trace', async () => {
      const run = await port.runProgram({ language, source: exportedCode(doc, language) });
      expect(run.traced).toBe(true);
      const applied = execute(createEmptyDocument(), 'apply_code_trace', { trace: run.trace });
      expect(applied.affected.length).toBe(PRIMITIVES.length + 1);
      expect(JSON.stringify(applied.document.featureHistory)).toContain('=width');
      const changed = execute(applied.document, 'set_parameter', { name: 'width', expression: '120' });
      const replayed = execute(changed.document, 'replay_history', {});
      const plate = Object.values(replayed.document.entities).find((e) => e.name === 'Base plate');
      const box = llullBox(plate!, replayed.document);
      expect(box.max[0]! - box.min[0]!).toBeCloseTo(120, 3);
    }, 120_000);

    it('keeps names and colours', () => {
      expect(solids.some((solid) => solid.name === 'Base plate')).toBe(true);
      expect(solids.find((solid) => solid.name === 'Cylinder')?.color?.toLowerCase()).toBe('#336699');
    });

    it('matches llull bounding boxes per solid (position / rotation / axis / sweep conventions)', () => {
      expectBoxesMatch(doc, language, (name) => {
        const solid = solids.find((candidate) => candidate.name === name);
        return solid === undefined ? undefined : { min: solid.box[0], max: solid.box[1] };
      });
    });
  });
}

afterAll(() => setGeometryKernel(null));

describeLanguage('cadquery', hasCadQuery);
describeLanguage('build123d', hasBuild123d);

describe.skipIf(requireTool('python', hasCadQuery))('parametric round trip (cadquery)', () => {
  let doc: CadDocument;
  let code: string;
  let traced: unknown;

  beforeAll(async () => {
    expect(await installGeometryKernel()).toBe(true);
    doc = buildFixture();
    code = exportedCode(doc, 'cadquery');
    const run = await port.runProgram({ language: 'cadquery', source: code });
    expect(run.traced).toBe(true);
    traced = run.trace;
  }, 120_000);

  it('code declares parameters and expressions', () => {
    expect(code).toContain('width = param("width", 80)');
    expect(code).toContain('thickness = param("thickness", width / 10)');
  });

  it('apply_code_trace rebuilds a feature history that keeps =expr dimensions', () => {
    const applied = execute(createEmptyDocument(), 'apply_code_trace', { trace: traced });
    expect(applied.affected.length).toBeGreaterThan(0);
    expect(applied.document.parameters['width']?.value).toBe(80);
    expect(applied.document.parameters['thickness']?.value).toBe(8);
    const history = JSON.stringify(applied.document.featureHistory);
    expect(history).toContain('=width');
    expect(history).toContain('thickness');
  });

  const widenedPlate = (): { document: CadDocument } => {
    const applied = execute(createEmptyDocument(), 'apply_code_trace', { trace: traced });
    const changed = execute(applied.document, 'set_parameter', { name: 'width', expression: '120' });
    return execute(changed.document, 'replay_history', {});
  };

  it('set_parameter width=120 + replay_history makes the plate 120 wide', () => {
    const replayed = widenedPlate();
    expect(replayed.document.parameters['width']?.value).toBe(120);
    expect(replayed.document.parameters['thickness']?.value).toBe(12);
    const plate = Object.values(replayed.document.entities).find((e) => e.name === 'Base plate');
    expect(plate).toBeDefined();
    const box = llullBox(plate!, replayed.document);
    expect(box.max[0]! - box.min[0]!).toBeCloseTo(120, 3);
    expect(box.max[2]! - box.min[2]!).toBeCloseTo(12, 3);
    expect(box.max[1]! - box.min[1]!).toBeCloseTo(40, 3);
  });

  it('export_code of the rebuilt model reproduces the parameter declaration', () => {
    const replayed = widenedPlate();
    const again = exportedCode(replayed.document, 'cadquery');
    expect(again).toContain('width = param("width", 120)');
    expect(again).toContain('thickness = param("thickness", width / 10)');
  });
});

describe.skipIf(requireTool('python', hasCadQuery))('non-llull scripts (cadquery)', () => {
  it('raw CadQuery is traced:false and imported as one mesh with the right bbox', async () => {
    const run = await port.runProgram({ language: 'cadquery', source: 'import cadquery as cq\nresult = cq.Workplane().box(10,20,30)\n' });
    expect(run.traced).toBe(false);
    const applied = execute(createEmptyDocument(), 'apply_code_trace', { trace: run.trace });
    expect(applied.affected).toHaveLength(1);
    const entity = applied.document.entities[applied.affected[0]!]!;
    expect(entity.kind).toBe('mesh');
    const box = llullBox(entity, applied.document);
    expect(maxDeviation(box, { min: [-5, -10, -15], max: [5, 10, 15] })).toBeLessThan(1e-6);
  }, 120_000);

  it('script stdout cannot corrupt the JSON response and is returned as log', async () => {
    const run = await port.runProgram({
      language: 'cadquery',
      source: 'import cadquery as cq\nprint("hello {not json}")\nresult = cq.Workplane().box(1,1,1)\n',
    });
    expect(run.traced).toBe(false);
    expect(run.log).toContain('hello {not json}');
  });

  it('a raising script surfaces its error message', async () => {
    await expect(
      port.runProgram({ language: 'cadquery', source: 'import cadquery as cq\nraise ValueError("kaboom 42")\n' }),
    ).rejects.toThrow(/kaboom 42/);
  });

  it('a script without a result is rejected with a clear error', async () => {
    await expect(port.runProgram({ language: 'cadquery', source: 'x = 1\n' })).rejects.toThrow(/.+/);
  });

  it('rejects a syntax error', async () => {
    await expect(port.runProgram({ language: 'cadquery', source: 'def (:\n' })).rejects.toThrow(/SyntaxError|syntax/i);
  });
});

/** Two disjoint unit-leg tetrahedra (volume 1000 / 6 each) in ONE mesh entity, like a merged railing or post set. */
function twoBodyMesh(): CadDocument {
  const tet = (dx: number): number[] => [dx, 0, 0, dx + 10, 0, 0, dx, 10, 0, dx, 0, 10];
  const faces = (b: number): number[] => [b, b + 2, b + 1, b, b + 1, b + 3, b + 1, b + 2, b + 3, b, b + 3, b + 2];
  const result = execute(createEmptyDocument(), 'import_mesh', {
    bodies: [{ positions: [...tet(0), ...tet(50)], indices: [...faces(0), ...faces(4)], name: 'Two bodies' }],
  });
  expect(result.affected).toHaveLength(1);
  return result.document;
}

describeNative('STEP round trip on the native kernel (export_step -> tessellate_step)', () => {
  const kernels = liveKernels();
  const ctx = (): ExecutionContext => ({ ...defaultContext(), kernel: kernels.occt });

  async function stepBodies(doc: CadDocument): Promise<StepBody[]> {
    const file = await exportStepFile(() => doc, null, { save: false, context: ctx() });
    if ('error' in file) throw new Error(file.error);
    const read = execute(createEmptyDocument(), 'tessellate_step', { stepBase64: file.stepBase64 }, ctx());
    const bodies = (read.data as { bodies?: StepBody[] } | undefined)?.bodies;
    if (bodies === undefined) throw new Error(read.summary);
    return bodies;
  }

  it('one body per solid, names, colours and llull bounding boxes', async () => {
    const doc = execute(createEmptyDocument(), 'build_project', { actions: fixtureActions() }, ctx()).document;
    const bodies = await stepBodies(doc);
    expect(bodies).toHaveLength(PRIMITIVES.length + 1);
    expect(bodies.find((body) => body.name === 'Cylinder')?.color?.toLowerCase()).toBe('#336699');
    expectBoxesMatch(doc, 'native STEP', (name) => {
      const body = bodies.find((candidate) => candidate.name === name);
      return body === undefined ? undefined : stepBox(body.positions);
    });
  }, 180_000);

  it('a mesh entity of disjoint bodies exports and reads back over its whole extent', async () => {
    const box = stepBox((await stepBodies(twoBodyMesh())).flatMap((body) => body.positions));
    expect(box.min[0]).toBeCloseTo(0, 3);
    expect(box.max[0]).toBeCloseTo(60, 3);
  }, 120_000);

  it('two solids that share a name (repeated parts) are both kept', async () => {
    let doc = createEmptyDocument();
    for (const x of [0, 40]) {
      const added = execute(doc, 'add_box', { size: [10, 10, 10], position: [x, 0, 5] });
      doc = execute(added.document, 'set_entity_name', { id: added.affected[0]!, name: 'Feed table' }).document;
    }
    const bodies = await stepBodies(doc);
    expect(bodies).toHaveLength(2);
    expect(bodies.every((body) => body.name?.startsWith('Feed table') === true)).toBe(true);
  }, 120_000);
});

describe.skipIf(requireTool('python', hasCadQuery))('probe op', () => {
  it('reports python and cadquery versions', () => {
    expect(cadqueryProbe.cadquery).toMatch(/\d/);
  });
});

describe.skipIf(requireTool('python', hasCadQuery))('fidelity summary', () => {
  it('prints the per-primitive deviation table', () => {
    const lines = deviationTable.map(
      (row) => `${row.language.padEnd(9)} ${row.name.padEnd(20)} dev=${row.deviation.toFixed(4)} tol=${row.tolerance.toFixed(4)}`,
    );
    if (process.env['LLULL_TEST_PRINT_FIDELITY'] === '1') console.warn(lines.join('\n'));
    expect(deviationTable.every((row) => row.deviation <= row.tolerance)).toBe(true);
  });
});
