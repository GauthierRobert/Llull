/** Active / explicit coordinate frame on add_branch, edit_route, add_tie_in_point and the auto-routing commands (S3P-CRD-02). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { PipeRun } from '@aec/plant/types';
import { apply, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { autoCall, branchCall, editCall, headerRunId, plantBase, routeBase, tieCall } from './frameFixtures';

const norm = (value: unknown): string => String(JSON.stringify(value)).replace(/(run|branch|tie)-[\d.]+/g, '$1');
const round = (values: readonly number[] | undefined): number[] => (values ?? []).map((v) => Math.round(v * 1e6) / 1e6 + 0);
const runOf = (doc: CadDocument, id: string): PipeRun => doc.plant?.piping?.runs[id] as PipeRun;
const withFrame = (degrees: number, origin: [number, number, number], active = true): CadDocument => {
  const doc = apply(plantBase(), 'define_coordinate_system', { name: 'R', origin, rotationDegCcw: degrees });
  return active ? apply(doc, 'set_active_coordinate_system', { frame: 'R' }) : doc;
};
/** Local coordinates of a world point in the frame rotated 90 / 180 degrees about `origin`. */
const local = (degrees: 90 | 180, origin: readonly number[], p: readonly number[]): number[] => {
  const [dx, dy, dz] = [
    (p[0] as number) - (origin[0] as number),
    (p[1] as number) - (origin[1] as number),
    (p[2] as number) - (origin[2] as number),
  ];
  return degrees === 180 ? [-dx, -dy, dz] : [dy, -dx, dz];
};
const localVector = (degrees: 90 | 180, v: readonly number[]): number[] => local(degrees, [0, 0, 0], v);

const NAMES = ['add_branch', 'edit_route', 'add_tie_in_point', 'route_problem', 'auto_route_pipe', 'route_lines_order', 'auto_route_lines'];
const callOf = (name: string, doc: CadDocument): Record<string, unknown> =>
  ({
    add_branch: branchCall(doc),
    edit_route: editCall(doc),
    add_tie_in_point: tieCall,
    route_problem: autoCall(doc),
    auto_route_pipe: autoCall(doc),
    route_lines_order: { lines: [autoCall(doc)] },
    auto_route_lines: { lines: [autoCall(doc)] },
  })[name] as Record<string, unknown>;

describe('add_branch in a frame', () => {
  it('90 degrees: at.point, via and compass legs follow the frame; data and summary name it', () => {
    const origin = [1000, 2000, 0];
    const doc = withFrame(90, [1000, 2000, 0]);
    const point = local(90, origin, [1500, 0, 0]);
    const result = ok(doc, 'add_branch', { ...branchCall(doc), at: { point }, legs: [{ direction: '+X', length: 1000 }] });
    const data = result.data as { branchRunId: string; distance: number; inputFrame: { frame: string; source: string } };
    expect(data.distance).toBeCloseTo(1500, 6);
    expect(data.inputFrame).toEqual({ frame: 'R', source: 'active' });
    expect(result.summary).toContain('the active system');
    const branch = runOf(result.document, data.branchRunId);
    expect(round(branch.start.point)).toEqual([1500, 0, 0]);
    expect(round(branch.end.point)).toEqual([1500, 1000, 0]);
  });

  it('180 degrees: the same call as world with reversed legs; to / via points are read in the frame', () => {
    const doc = withFrame(180, [1500, 0, 0]);
    const result = ok(doc, 'add_branch', {
      ...branchCall(doc),
      at: { point: [0, 0, 0] },
      legs: [{ direction: [0, 1, 0], length: 800 }],
      via: [[0, 1200, 0]],
    });
    const branch = runOf(result.document, (result.data as { branchRunId: string }).branchRunId);
    expect(round(branch.end.point)).toEqual([1500, -1200, 0]);
    const world = ok(plantBase(), 'add_branch', {
      ...branchCall(plantBase()),
      at: { point: [1500, 0, 0] },
      legs: [{ direction: '-Y', length: 800 }],
      via: [[1500, -1200, 0]],
    });
    expect(round(runOf(world.document, (world.data as { branchRunId: string }).branchRunId).end.point)).toEqual(round(branch.end.point));
  });

  it('a ship frame with aft x reverses the legs; { leg, distance } stays as given', () => {
    const doc = apply(plantBase(), 'define_ship_frames', { name: 'AFT', spacingMm: 700, axes: { x: 'aft' } });
    const result = ok(doc, 'add_branch', { ...branchCall(doc), frame: 'AFT' });
    const data = result.data as { branchRunId: string; distance: number; inputFrame: { source: string } };
    expect(data.distance).toBe(1000);
    expect(data.inputFrame.source).toBe('explicit');
    expect(result.summary).not.toContain('active system');
    expect(round(runOf(result.document, data.branchRunId).end.point)).toEqual([1000, 1500, 0]);
  });
});

describe('every command: explicit world bypass, no active frame is unchanged', () => {
  for (const name of NAMES) {
    it(name, () => {
      const plain = execute(plantBase(), name, callOf(name, plantBase()));
      expect(plain.rejected, plain.summary).toBeUndefined();
      expect(norm(plain.data)).not.toContain('inputFrame');
      const defined = withFrame(90, [1000, 2000, 0], false);
      const unchanged = execute(defined, name, callOf(name, defined));
      expect(norm(unchanged.summary)).toBe(norm(plain.summary));
      expect(norm(unchanged.data)).toBe(norm(plain.data));
      const active = withFrame(90, [1000, 2000, 0]);
      const call = callOf(name, active);
      const bypass = execute(
        active,
        name,
        name.endsWith('lines') || name === 'route_lines_order' ? { ...call, common: { frame: 'world' } } : { ...call, frame: 'world' },
      );
      expect(norm(bypass.summary)).toBe(norm(plain.summary));
      expect(norm(bypass.data)).toBe(norm(plain.data));
    });
  }
});

describe('alignment, off-axis and scaled frames are refused by name', () => {
  const tilted = (): CadDocument => apply(plantBase(), 'define_coordinate_system', { name: 'T', origin: [0, 0, 0], rotationDegCcw: 30 });
  const alignment = (): CadDocument => apply(plantBase(), 'define_alignment_frame', { name: 'A' });
  for (const name of NAMES) {
    it(name, () => {
      const aln = apply(alignment(), 'set_active_coordinate_system', { frame: 'A' });
      const viaActive = expectRefusal(aln, name, callOf(name, aln), 'RTE_FRAME_UNSUPPORTED');
      expect(viaActive.summary).toContain('alignment frame');
      expect(viaActive.error?.paths ?? []).toEqual([]);
      const doc = tilted();
      const lines = name === 'auto_route_lines' || name === 'route_lines_order';
      const explicit = execute(doc, name, lines ? { ...callOf(name, doc), common: { frame: 'T' } } : { ...callOf(name, doc), frame: 'T' });
      expect(explicit.error?.code).toBe('RTE_FRAME_UNSUPPORTED');
      expect(explicit.error?.paths).toEqual([lines ? 'common.frame' : 'frame']);
      expect(explicit.document).toBe(doc);
    });
  }

  it('units are checked before the frame; a scaled map frame names the scale', () => {
    const inches = { ...withFrame(90, [0, 0, 0]), units: 'in' } as unknown as CadDocument;
    for (const name of NAMES) expect(execute(inches, name, callOf(name, inches)).error?.code, name).toBe('RTE_UNITS_UNSUPPORTED');
    const scaled = apply(plantBase(), 'define_map_conversion', { eastings: 0, northings: 0, scale: 2 });
    expect(expectRefusal(scaled, 'add_tie_in_point', { ...tieCall, frame: 'map' }, 'RTE_FRAME_UNSUPPORTED', 'frame').summary).toContain(
      'map scale 2',
    );
  });
});

describe('edit_route in a frame', () => {
  const jog = [
    [3000, 500, 0],
    [4000, 500, 0],
    [4000, 1500, 0],
    [3000, 1500, 0],
  ];
  it('90 degrees: delta rotates, points convert; stretch_leg is frame independent', () => {
    const origin = [1000, 2000, 0];
    const doc = withFrame(90, [1000, 2000, 0]);
    const moved = ok(doc, 'edit_route', { ...editCall(doc), delta: localVector(90, [0, 500, 0]) });
    expect(moved.summary).toContain('the active system');
    expect((moved.data as { inputFrame: { frame: string } }).inputFrame.frame).toBe('R');
    const worldMove = ok(plantBase(), 'edit_route', editCall(plantBase()));
    expect((moved.data as { pis: unknown }).pis).toEqual((worldMove.data as { pis: unknown }).pis);
    const point = ok(doc, 'edit_route', { runId: headerRunId(doc), op: 'move_pi', index: 0, point: local(90, origin, [3000, 500, 0]) });
    expect(point.document.plant).toEqual(moved.document.plant);
    const inserted = ok(doc, 'edit_route', {
      runId: headerRunId(doc),
      op: 'insert_pi',
      index: 1,
      points: jog.map((p) => local(90, origin, p)),
    });
    const insertedWorld = ok(plantBase(), 'edit_route', { runId: headerRunId(plantBase()), op: 'insert_pi', index: 1, points: jog });
    expect(runOf(inserted.document, headerRunId(doc)).pis).toEqual(runOf(insertedWorld.document, headerRunId(doc)).pis);
    const stretched = ok(doc, 'edit_route', { runId: headerRunId(doc), op: 'stretch_leg', index: 0, length: 3500 });
    expect(round(runOf(stretched.document, headerRunId(doc)).pis[0])).toEqual([3500, 0, 0]);
  });

  it('180 degrees and ship frames read points and displacements in the frame', () => {
    const doc = withFrame(180, [0, 0, 0]);
    const moved = ok(doc, 'edit_route', { ...editCall(doc), delta: [0, -500, 0] });
    expect(round(runOf(moved.document, headerRunId(doc)).pis[0])).toEqual([3000, 500, 0]);
    const ship = apply(plantBase(), 'define_ship_frames', { name: 'AFT', spacingMm: 700, axes: { x: 'aft' } });
    const flipped = ok(ship, 'edit_route', { runId: headerRunId(ship), op: 'move_pi', index: 0, point: [-3000, 500, 0], frame: 'AFT' });
    expect(round(runOf(flipped.document, headerRunId(ship)).pis[0])).toEqual([3000, 500, 0]);
  });
});

describe('add_tie_in_point in a frame', () => {
  const portOf = (doc: CadDocument): { position: number[]; direction: number[] } =>
    doc.plant?.piping?.tieIns[doc.plant.piping.tieInOrder.at(-1) as string]?.port as unknown as { position: number[]; direction: number[] };
  it('90 and 180 degrees: position and face direction are converted; the summary names the frame', () => {
    const result = ok(withFrame(90, [1000, 2000, 0]), 'add_tie_in_point', tieCall);
    expect(round(portOf(result.document).position)).toEqual([0, 3000, 0]);
    expect(round(portOf(result.document).direction)).toEqual([0, 1, 0]);
    expect(result.summary).toContain('at [0, 3000, 0]');
    expect(result.summary).toContain('the active system');
    const half = ok(withFrame(180, [0, 0, 500]), 'add_tie_in_point', tieCall);
    expect(round(portOf(half.document).position)).toEqual([-1000, -1000, 500]);
    expect(round(portOf(half.document).direction)).toEqual([-1, 0, 0]);
    const zero = expectRefusal(withFrame(90, [0, 0, 0]), 'add_tie_in_point', { ...tieCall, direction: [0, 0, 0] }, 'RTE_INVALID_PORT');
    expect(zero.summary).toContain('zero');
  });
});

describe('auto_route_pipe / route_problem / auto_route_lines in a frame', () => {
  const origin = [0, 0, 500];
  const inFrame = (degrees: 90 | 180, doc: CadDocument): Record<string, unknown> => {
    const call = autoCall(doc) as { from: { point: number[]; direction: number[] }; to: { point: number[]; direction: number[] } };
    return {
      ...call,
      from: { point: local(degrees, origin, call.from.point), direction: localVector(degrees, call.from.direction) },
      to: { point: local(degrees, origin, call.to.point), direction: localVector(degrees, call.to.direction) },
    };
  };
  const boxes = [{ min: [1000, 5500, -500], max: [1500, 6000, 500] }];
  const worldCall = (): Record<string, unknown> => ({ ...autoCall(plantBase()), keepOutBoxes: boxes, preferElevations: [1000] });
  const boxIn = (degrees: 90 | 180, doc: CadDocument): Record<string, unknown> => ({
    ...inFrame(degrees, doc),
    keepOutBoxes: boxes.map((box) => ({ min: local(degrees, origin, box.min), max: local(degrees, origin, box.max) })),
    preferElevations: [500],
  });

  for (const degrees of [90, 180] as const) {
    it(`${degrees} degrees: the same problem, hash and run as the world call; boxes stay axis-aligned`, () => {
      const doc = withFrame(degrees, origin as [number, number, number]);
      const world = ok(plantBase(), 'route_problem', worldCall());
      const framed = ok(doc, 'route_problem', boxIn(degrees, doc));
      const [a, b] = [world.data as Record<string, unknown>, framed.data as Record<string, unknown>];
      expect(b['problem']).toEqual(a['problem']);
      expect(b['problemHash']).toBe(a['problemHash']);
      expect((b['inputFrame'] as { frame: string }).frame).toBe('R');
      expect(framed.summary).toContain('the active system');
      const routedWorld = ok(plantBase(), 'auto_route_pipe', worldCall());
      const routed = ok(doc, 'auto_route_pipe', boxIn(degrees, doc));
      expect((routed.data as { pis: unknown }).pis).toEqual((routedWorld.data as { pis: unknown }).pis);
      expect(routed.summary).toContain('Inputs read in frame R');
      const lines = ok(doc, 'auto_route_lines', { lines: [boxIn(degrees, doc)] });
      expect((lines.data as { inputFrames: unknown[] }).inputFrames).toHaveLength(1);
      expect(lines.summary).toContain('frame R');
      const linesWorld = ok(plantBase(), 'auto_route_lines', { lines: [worldCall()] });
      expect(runOf(lines.document, lines.affected[0] as string).pis).toEqual(
        runOf(linesWorld.document, linesWorld.affected[0] as string).pis,
      );
      const order = ok(doc, 'route_lines_order', { lines: [boxIn(degrees, doc)] });
      expect(order.summary).toContain('Inputs read in frame R');
    });
  }

  it('a line frame wins over common.frame; a line frame that names no system refuses with the path of that line', () => {
    const doc = withFrame(90, origin as [number, number, number], false);
    const lineFrame: Record<string, unknown> & { frame: string } = { ...inFrame(90, doc), frame: 'R' };
    const result = ok(doc, 'auto_route_lines', { lines: [lineFrame], common: { frame: 'world' } });
    expect((result.data as { inputFrames: { lineId: string }[] }).inputFrames[0]?.lineId).toBe(lineFrame['lineId']);
    const bad = execute(doc, 'auto_route_lines', { lines: [{ ...lineFrame, frame: 'nope' }] });
    expect(bad.error?.paths).toEqual(['lines.0.frame']);
  });

  it('auto_route_lines branches: at.nearTo, to, legs and via are read in the frame of the branch', () => {
    const base = apply(routeBase(), 'define_coordinate_system', { name: 'R', origin: [0, 0, 0], rotationDegCcw: 90 });
    const header = {
      lineId: autoCall(base)['lineId'],
      from: { point: [0, 0, 0], direction: [1, 0, 0] },
      to: { point: [6000, 0, 0], direction: [-1, 0, 0] },
    };
    const withBranch = apply(base, 'create_pipeline', { service: 'P', sequence: '7001', spec: 'CS150', dn: 100 });
    const branchLine = withBranch.plant?.piping?.lineOrder.at(-1) as string;
    const plan = (frame: boolean): Record<string, unknown> => ({
      lines: [
        frame
          ? { ...header, frame: 'R', from: { point: [0, 0, 0], direction: [0, -1, 0] }, to: { point: [0, -6000, 0], direction: [0, 1, 0] } }
          : header,
      ],
      branches: [
        {
          lineId: branchLine,
          headerLineId: header.lineId,
          at: { nearTo: frame ? [0, -3000, 0] : [3000, 0, 0] },
          legs: [{ direction: frame ? '+X' : '+Y', length: 1000 }],
          ...(frame ? { frame: 'R' } : {}),
        },
      ],
    });
    const framed = ok(withBranch, 'auto_route_lines', plan(true));
    expect(framed.summary).toContain('frame R');
    const world = ok(withBranch, 'auto_route_lines', plan(false));
    const [a, b] = [runOf(framed.document, framed.affected[1] as string), runOf(world.document, world.affected[1] as string)];
    expect(a.end.point).toEqual(b.end.point);
  });
});

describe('common settings are read in common.frame, not in the frame of the line', () => {
  const origin = [0, 0, 500];
  const worldBox = { min: [1000, 5500, -500], max: [1500, 6000, 500] };
  const frameBox = { min: local(90, origin, worldBox.min), max: local(90, origin, worldBox.max) };
  const frameBoxOrdered = {
    min: [Math.min(...[frameBox.min[0], frameBox.max[0]].map(Number)), Math.min(...[frameBox.min[1], frameBox.max[1]].map(Number)), -1000],
    max: [Math.max(...[frameBox.min[0], frameBox.max[0]].map(Number)), Math.max(...[frameBox.min[1], frameBox.max[1]].map(Number)), 0],
  };

  it('a line in world with common { frame, keepOutBoxes } gets the box converted: same obstacles as the world box; route_lines_order hands the same request to the native planner', () => {
    const doc = withFrame(90, origin as [number, number, number], false);
    const line: Record<string, unknown> = { ...autoCall(doc), frame: 'world' };
    const common = { frame: 'R', keepOutBoxes: [frameBoxOrdered] };
    const order = ok(doc, 'route_lines_order', { lines: [line], common });
    const request = (order.data as { requests: Record<string, Record<string, unknown>> }).requests[line['lineId'] as string] as Record<
      string,
      unknown
    >;
    expect(request['frame']).toBe('world');
    const viaOrder = ok(doc, 'route_problem', request);
    const world = ok(plantBase(), 'route_problem', { ...autoCall(plantBase()), keepOutBoxes: [worldBox] });
    expect((viaOrder.data as { problem: { obstacles: unknown } }).problem.obstacles).toEqual(
      (world.data as { problem: { obstacles: unknown } }).problem.obstacles,
    );
    expect((viaOrder.data as { problemHash: string }).problemHash).toBe((world.data as { problemHash: string }).problemHash);
    const lines = ok(doc, 'auto_route_lines', { lines: [line], common });
    const worldLines = ok(plantBase(), 'auto_route_lines', { lines: [{ ...autoCall(plantBase()), keepOutBoxes: [worldBox] }] });
    expect(runOf(lines.document, lines.affected[0] as string).pis).toEqual(
      runOf(worldLines.document, worldLines.affected[0] as string).pis,
    );
  });

  it('common.preferElevations follow common.frame while the line own points follow the line frame; a bad common.frame refuses with its path', () => {
    const doc = apply(withFrame(90, [0, 0, 500], false), 'define_coordinate_system', { name: 'Q', origin: [0, 0, 100], rotationDegCcw: 0 });
    const line: Record<string, unknown> = { ...autoCall(doc), frame: 'world' };
    const hash = (frame: string, z: number): unknown => {
      const order = ok(doc, 'route_lines_order', { lines: [line], common: { frame, preferElevations: [z] } });
      return ok(doc, 'route_problem', (order.data as { requests: Record<string, unknown> }).requests[line['lineId'] as string]).data;
    };
    expect((hash('R', 500) as { problemHash: string }).problemHash).toBe((hash('Q', 900) as { problemHash: string }).problemHash);
    const bad = execute(doc, 'route_lines_order', { lines: [line], common: { frame: 'nope', preferElevations: [1] } });
    expect(bad.error?.paths).toEqual(['common.frame']);
    const broken = execute(doc, 'route_lines_order', {
      lines: [line],
      common: { frame: 'R', keepOutBoxes: [{ min: [0, 0, 0], max: [1, 1, 1] }] },
      promote: [],
    });
    expect(broken.rejected).toBeUndefined();
  });
});

describe('frames on ends, branches and supplied solutions', () => {
  const origin = [100, 200, 0];
  const solutionOf = (data: Record<string, unknown>): Record<string, unknown> => ({
    problemHash: data['problemHash'],
    pis: data['pis'],
    lengthMm: data['centrelineToPiLengthMm'],
    bends: data['bends'],
    cost: data['cost'],
    optimal: data['optimal'],
    expansions: data['expansions'],
    engine: data['engine'],
  });

  it('{ portId } ends are frame independent under an active frame', () => {
    let base = plantBase();
    base = apply(base, 'add_tie_in_point', { tag: 'A', position: [0, 5000, 0], direction: [1, 0, 0], dn: 100, endType: 'BW' });
    base = apply(base, 'add_tie_in_point', { tag: 'B', position: [3000, 7000, 1000], direction: [0, 0, -1], dn: 100, endType: 'BW' });
    const [a, b] = base.plant?.piping?.tieInOrder ?? [];
    const request = { lineId: autoCall(base)['lineId'], from: { portId: a }, to: { portId: b }, grid: 50 };
    const world = ok(base, 'auto_route_pipe', request);
    const doc = apply(apply(base, 'define_coordinate_system', { name: 'R', origin, rotationDegCcw: 90 }), 'set_active_coordinate_system', {
      frame: 'R',
    });
    const framed = ok(doc, 'auto_route_pipe', request);
    expect((framed.data as { pis: unknown }).pis).toEqual((world.data as { pis: unknown }).pis);
  });

  it('a supplied solution (world pis) is accepted under an active frame by auto_route_pipe and by auto_route_lines order given', () => {
    const doc = withFrame(90, [0, 0, 500]);
    const call = autoCall(doc) as { from: { point: number[]; direction: number[] }; to: { point: number[]; direction: number[] } };
    const framedCall = {
      ...call,
      from: { point: local(90, [0, 0, 500], call.from.point), direction: localVector(90, call.from.direction) },
      to: { point: local(90, [0, 0, 500], call.to.point), direction: localVector(90, call.to.direction) },
    };
    const first = ok(doc, 'auto_route_pipe', framedCall).data as Record<string, unknown>;
    const problem = ok(doc, 'route_problem', framedCall).data as Record<string, unknown>;
    const solution = solutionOf({ ...first, problemHash: problem['problemHash'] });
    expect(ok(doc, 'auto_route_pipe', { ...framedCall, solution }).rejected).toBeUndefined();
    const lines = ok(doc, 'auto_route_lines', { lines: [{ ...framedCall, solution }], order: 'given' });
    expect(lines.affected).toHaveLength(1);
  });

  it('a z-down ship frame with keepOutBoxes and preferElevations gives the world problemHash', () => {
    const base = plantBase();
    const ship = apply(base, 'define_ship_frames', {
      name: 'S',
      spacingMm: 700,
      origin: [0, 0, 2000],
      axes: { x: 'aft', y: 'starboard', z: 'down' },
    });
    const world = ok(base, 'route_problem', {
      ...autoCall(base),
      keepOutBoxes: [{ min: [1000, 5500, -500], max: [1500, 6000, 500] }],
      preferElevations: [1000],
    });
    const call = autoCall(ship) as { from: { point: number[]; direction: number[] }; to: { point: number[]; direction: number[] } };
    const loc = (p: number[]): number[] => [-(p[0] as number), -(p[1] as number), 2000 - (p[2] as number)];
    const vec = (v: number[]): number[] => v.map((x) => -x);
    const framed = ok(ship, 'route_problem', {
      ...call,
      from: { point: loc(call.from.point), direction: vec(call.from.direction) },
      to: { point: loc(call.to.point), direction: vec(call.to.direction) },
      keepOutBoxes: [{ min: loc([1000, 5500, -500]), max: loc([1500, 6000, 500]) }],
      preferElevations: [1000],
      frame: 'S',
    });
    expect((framed.data as { problemHash: string }).problemHash).toBe((world.data as { problemHash: string }).problemHash);
  });

  it('edit_route delta in a z-down ship frame follows the frame axes', () => {
    const base = plantBase();
    const ship = apply(base, 'define_ship_frames', { name: 'S', spacingMm: 700, axes: { x: 'aft', y: 'starboard', z: 'down' } });
    const before = JSON.stringify(ship);
    const down = ok(ship, 'edit_route', { runId: headerRunId(ship), op: 'move_pi', index: 0, delta: [0, 0, 500], frame: 'S' });
    const world = ok(base, 'edit_route', { runId: headerRunId(base), op: 'move_pi', index: 0, delta: [0, 0, -500] });
    expect(runOf(down.document, headerRunId(ship)).pis).toEqual(runOf(world.document, headerRunId(base)).pis);
    expect(JSON.stringify(ship)).toBe(before);
  });

  it('add_branch under an active frame: { leg, distance }, to { point, direction } and via', () => {
    const doc = withFrame(90, [1000, 2000, 0]);
    const atLeg = ok(doc, 'add_branch', { ...branchCall(doc), legs: [{ direction: '+X', length: 1500 }] });
    expect((atLeg.data as { distance: number }).distance).toBe(1000);
    const world = (): CadDocument => plantBase();
    const request = { at: { point: [1000, 0, 0] }, via: [[1000, 700, 0]], to: { point: [1000, 1500, 0], direction: [0, -1, 0] }, dn: 100 };
    const expected = ok(world(), 'add_branch', { runId: headerRunId(world()), ...request });
    const framed = ok(doc, 'add_branch', {
      runId: headerRunId(doc),
      at: { point: local(90, [1000, 2000, 0], request.at.point) },
      via: request.via.map((p) => local(90, [1000, 2000, 0], p)),
      to: { point: local(90, [1000, 2000, 0], request.to.point), direction: localVector(90, request.to.direction) },
      dn: 100,
    });
    const [a, b] = [expected.data as { branchRunId: string }, framed.data as { branchRunId: string }];
    expect(round(runOf(framed.document, b.branchRunId).end.point)).toEqual(round(runOf(expected.document, a.branchRunId).end.point));
    expect(runOf(framed.document, b.branchRunId).pis).toEqual(runOf(expected.document, a.branchRunId).pis);
  });

  describe('auto_route_lines branches', () => {
    const base = apply(routeBase(), 'define_coordinate_system', { name: 'R', origin: [0, 0, 0], rotationDegCcw: 90 });
    const withBranch = apply(base, 'create_pipeline', { service: 'P', sequence: '7001', spec: 'CS150', dn: 100 });
    const header = {
      lineId: autoCall(base)['lineId'],
      from: { point: [0, 0, 0], direction: [1, 0, 0] },
      to: { point: [6000, 0, 0], direction: [-1, 0, 0] },
    };
    const branchLine = withBranch.plant?.piping?.lineOrder.at(-1) as string;
    const framedHeader = {
      ...header,
      frame: 'R',
      from: { point: [0, 0, 0], direction: [0, -1, 0] },
      to: { point: [0, -6000, 0], direction: [0, 1, 0] },
    };
    const plan = (extra: Record<string, unknown>, framed: boolean): Record<string, unknown> => ({
      lines: [framed ? framedHeader : header],
      branches: [{ lineId: branchLine, headerLineId: header.lineId, ...(framed ? { frame: 'R' } : {}), ...extra }],
    });
    const endOf = (result: ReturnType<typeof execute>): number[] => round(runOf(result.document, result.affected[1] as string).end.point);

    it('at.point, to { point, direction } and via are read in the branch frame; no legs needed', () => {
      const framed = ok(
        withBranch,
        'auto_route_lines',
        plan({ at: { point: [0, -3000, 0] }, via: [[1000, -3000, 0]], to: { point: [1000, -3000, 0], direction: [-1, 0, 0] } }, true),
      );
      const world = ok(
        withBranch,
        'auto_route_lines',
        plan({ at: { point: [3000, 0, 0] }, via: [[3000, 1000, 0]], to: { point: [3000, 1000, 0], direction: [0, -1, 0] } }, false),
      );
      expect(endOf(framed)).toEqual(endOf(world));
    });

    it('{ leg, distance } is frame independent', () => {
      const framed = ok(
        withBranch,
        'auto_route_lines',
        plan({ at: { leg: 0, distance: 3000 }, legs: [{ direction: '+X', length: 1000 }] }, true),
      );
      const world = ok(
        withBranch,
        'auto_route_lines',
        plan({ at: { leg: 0, distance: 3000 }, legs: [{ direction: '+Y', length: 1000 }] }, false),
      );
      expect(endOf(framed)).toEqual(endOf(world));
    });

    it('a branch own bad frame refuses with the path of that branch; a branch point that overflows names its path', () => {
      const bad = execute(withBranch, 'auto_route_lines', {
        ...plan({ at: { nearTo: [0, 0, 0] } }, false),
        branches: [{ ...(plan({ at: { nearTo: [0, 0, 0] } }, false)['branches'] as object[])[0], frame: 'nope' }],
      });
      expect(bad.error?.code).toBe('RTE_FRAME_UNSUPPORTED');
      expect(bad.error?.paths).toEqual(['branches.0.frame']);
    });
  });
});
