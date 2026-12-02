/** Routing in a frame (S3P-CRD-02): 180 / 270 degree frames, z-down ship frames, slopes, vector legs, branch starts, point shapes and refusal paths. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { getElectrical } from '@aec/systems/electrical/model';
import { apply, expectRefusal } from '../../../helpers/commandAssertions';
import { routeFrame, type RouteBasis } from '@aec/systems/coordinates/routeFrame';
import { framePipeParams } from '@aec/plant/piping/commands/routeFrame';
import { framedRoute } from '@aec/systems/electrical/route/framedRoute';
import { ductCall, pipeCall, routeBase, trayCall } from './frameFixtures';

const lastRun = (
  doc: CadDocument,
): { start: { point: number[] }; end: { point: number[] }; pis: number[][]; inline?: Array<Record<string, unknown>> } =>
  doc.plant?.piping?.runs[doc.plant.piping.runOrder.at(-1) as string] as never;
const lineOf = (doc: CadDocument): string => doc.plant?.piping?.lineOrder.at(-1) as string;
const round = (point: readonly number[]): number[] => point.map((value) => Math.round(value * 1e6) / 1e6 + 0);
const ductRun = (doc: CadDocument): { start: number[]; legs: Array<{ direction: unknown }> } =>
  Object.values(doc.systems?.['hvac']?.['runs'] as Record<string, never>)[0] as never;
const trayRuns = (doc: CadDocument): Array<{ start: number[]; legs: Array<{ direction: unknown }> }> =>
  Object.values(getElectrical(doc).runs) as never;
const paths = (result: CommandResult): readonly string[] => result.error?.paths ?? [];

const withFrame = (rotationDegCcw: number): CadDocument =>
  apply(routeBase(), 'define_coordinate_system', { name: 'R', origin: [0, 0, 0], rotationDegCcw });
const header = (doc: CadDocument): CadDocument =>
  apply(doc, 'route_pipe', {
    lineId: lineOf(doc),
    frame: 'world',
    from: { point: [-6000, 0, 0], direction: [1, 0, 0] },
    legs: [{ direction: '+X', length: 12000 }],
  });

describe('route_pipe in rotated frames', () => {
  it.each([
    [180, [-3000, 0, 0], [-3000, -2000, 0]],
    [270, [0, -3000, 0], [2000, -3000, 0]],
  ])('%i degrees: compass legs follow the frame axes', (angle, corner, end) => {
    const doc = withFrame(angle);
    const result = execute(doc, 'route_pipe', { ...pipeCall(doc), frame: 'R' });
    expect(result.rejected, result.summary).toBeUndefined();
    const run = lastRun(result.document);
    expect([round(run.start.point), run.pis.map(round), round(run.end.point)]).toEqual([[0, 0, 0], [corner], end]);
  });

  it('a branch start converts onRun.at.point (a point) and leaves { leg, distance } alone', () => {
    const base = header(withFrame(180));
    const call = (at: unknown): Record<string, unknown> => ({
      lineId: lineOf(base),
      frame: 'R',
      from: { onRun: { runId: base.plant?.piping?.runOrder.at(-1), at } },
      legs: [{ direction: '+Y', length: 1500 }],
    });
    const byPoint = execute(base, 'route_pipe', call({ point: [2000, 0, 0] }));
    expect(byPoint.rejected, byPoint.summary).toBeUndefined();
    const branch = lastRun(byPoint.document);
    expect(round(branch.start.point)).toEqual([-2000, 0, 0]);
    expect(round(branch.end.point)).toEqual([-2000, -1500, 0]);
    expect(byPoint.summary).toContain('frame R');
    const byLeg = execute(base, 'route_pipe', call({ leg: 0, distance: 4000 }));
    expect(round(lastRun(byLeg.document).start.point)).toEqual([-2000, 0, 0]);
    const outside = execute(base, 'route_pipe', call({ point: [2000, 500, 0] }));
    expect(outside.rejected).toBe(true);
  });

  it('a label in a branch point is refused by name', () => {
    const base = header(withFrame(90));
    const refused = execute(base, 'route_pipe', {
      lineId: lineOf(base),
      frame: 'R',
      from: { onRun: { runId: base.plant?.piping?.runOrder.at(-1), at: { point: [2000, 0, 0] } } },
      legs: [{ direction: [1, 0, 0], length: 1500 }],
    });
    expect(refused.rejected).toBe(true);
    expect(round(lastRun(refused.document).start.point)).toEqual([-6000, 0, 0]);
  });
});

describe('route_pipe in a ship frame with z down', () => {
  const ship = (): CadDocument => apply(routeBase(), 'define_ship_frames', { name: 'KEEL', spacingMm: 700, axes: { z: 'down' } });

  it('+Z is world down, a fall stays a physical descent, vector legs and stem / flat directions are rotated', () => {
    const doc = ship();
    const down = execute(doc, 'route_pipe', {
      ...pipeCall(doc),
      frame: 'KEEL',
      from: { point: [0, 0, 0] },
      legs: [{ direction: '+Z', length: 1000 }],
    });
    expect(down.rejected, down.summary).toBeUndefined();
    expect(round(lastRun(down.document).end.point)).toEqual([0, 0, -1000]);
    const sloped = execute(doc, 'route_pipe', {
      ...pipeCall(doc),
      frame: 'KEEL',
      from: { point: [0, 0, 500], direction: [1, 0, 0] },
      legs: [{ direction: '+X', planLength: 8000, slope: { value: 1, unit: 'percent', fall: true } }],
    });
    expect(sloped.rejected, sloped.summary).toBeUndefined();
    const run = lastRun(sloped.document);
    expect(round(run.start.point)).toEqual([0, 0, -500]);
    expect(run.end.point[2]).toBeCloseTo(-580, 3);
    const rising = execute(doc, 'route_pipe', {
      ...pipeCall(doc),
      frame: 'KEEL',
      legs: [{ direction: [1, 0, 0], planLength: 8000, slope: { value: 1, unit: 'percent', fall: false } }],
    });
    expect(lastRun(rising.document).end.point[2]).toBeCloseTo(80, 3);
    const valve = execute(doc, 'route_pipe', {
      ...pipeCall(doc),
      frame: 'KEEL',
      legs: [{ direction: [1, 0, 0], length: 6000 }],
      inline: [{ type: 'valveGate', at: { leg: 0, centreDistance: 3000 }, stemDirection: [0, 0, 1] }],
    });
    expect(valve.rejected, valve.summary).toBeUndefined();
    expect(lastRun(valve.document).inline?.[0]?.['stemDirection']).toEqual([0, 0, -1]);
  });

  it('an eccentric reducer flatDirection is rotated with the frame', () => {
    const doc = apply(routeBase(), 'define_coordinate_system', { name: 'R', origin: [0, 0, 0], rotationDegCcw: 90 });
    const result = execute(doc, 'route_pipe', {
      ...pipeCall(doc),
      frame: 'R',
      legs: [
        { direction: '+X', length: 6000 },
        { direction: '+Y', length: 3000 },
      ],
      inline: [{ type: 'reducerEccentric', dn2: 80, at: { leg: 0, centreDistance: 3000 }, flatDirection: [0, 1, 0] }],
    });
    expect(result.rejected, result.summary).toBeUndefined();
    expect(lastRun(result.document).inline?.[0]?.['flatDirection']).toEqual([-1, 0, 0]);
  });

  it('to and via points of an open end are read in the frame; a bad frame names the path only when given', () => {
    const doc = withFrame(180);
    const result = execute(doc, 'route_pipe', {
      ...pipeCall(doc),
      frame: 'R',
      legs: [{ direction: '+X', length: 3000 }],
      to: { point: [3000, 2000, 0], direction: [0, -1, 0] },
      via: [[3000, 1000, 0]],
    });
    expect(result.rejected, result.summary).toBeUndefined();
    const run = lastRun(result.document);
    expect(round(run.end.point)).toEqual([-3000, -2000, 0]);
    const tilted = apply(routeBase(), 'define_coordinate_system', { name: 'T', origin: [0, 0, 0], rotationDegCcw: 30 });
    expect(paths(execute(tilted, 'route_pipe', { ...pipeCall(tilted), frame: 'T' }))).toEqual(['frame']);
    const active = apply(tilted, 'set_active_coordinate_system', { frame: 'T' });
    const viaActive = execute(active, 'route_pipe', pipeCall(active));
    expect(viaActive.error?.code).toBe('RTE_FRAME_UNSUPPORTED');
    expect(paths(viaActive)).toEqual([]);
  });
});

describe('route_duct and route_containment in frames', () => {
  it('vector legs and directions follow a 270 degree frame (duct and tray, tiers stay on world +Z)', () => {
    const doc = withFrame(270);
    const duct = execute(doc, 'route_duct', {
      ...ductCall,
      frame: 'R',
      from: { point: [0, 0, 2600], direction: [1, 0, 0] },
      legs: [
        { direction: [1, 0, 0], length: 3000 },
        { direction: [0, 1, 0], length: 2000 },
      ],
    });
    expect(duct.rejected, duct.summary).toBeUndefined();
    expect(ductRun(duct.document).legs.map((leg) => round(leg.direction as number[]))).toEqual([
      [0, -1, 0],
      [1, 0, 0],
    ]);
    const tray = execute(doc, 'route_containment', {
      ...trayCall,
      frame: 'R',
      from: { point: [0, 0, 4000], direction: [1, 0, 0] },
      legs: [
        { direction: [1, 0, 0], length: 3000 },
        { direction: [0, 1, 0], length: 2000 },
      ],
      tiers: { count: 2, pitchMm: 300 },
    });
    expect(tray.rejected, tray.summary).toBeUndefined();
    const runs = trayRuns(tray.document);
    expect(runs.map((run) => run.legs.map((leg) => round(leg.direction as number[])))).toEqual([
      [
        [0, -1, 0],
        [1, 0, 0],
      ],
      [
        [0, -1, 0],
        [1, 0, 0],
      ],
    ]);
    expect(runs.map((run) => run.start[2]).sort()).toEqual([4000, 4300]);
    const rotated180 = withFrame(180);
    const flipped = execute(rotated180, 'route_containment', { ...trayCall, frame: 'R' });
    expect(trayRuns(flipped.document)[0]?.legs[0]?.direction).toEqual('-X');
    const flippedDuct = execute(rotated180, 'route_duct', { ...ductCall, frame: 'R' });
    expect(ductRun(flippedDuct.document).legs[0]?.direction).toEqual('-X');
  });

  it('a label outside a ship frame, a 4-element point or direction are refused by name, not truncated', () => {
    const doc = withFrame(90);
    const noFrame = expectRefusal(routeBase(), 'route_duct', { ...ductCall, from: { point: ['Fr40', 0, 2600] } }, 'HVC_FRAME_UNSUPPORTED');
    expect(noFrame.summary).toContain('ship frame');
    expect(paths(noFrame)).toEqual([]);
    expectRefusal(doc, 'route_duct', { ...ductCall, frame: 'R', from: { point: ['Fr40', 0, 2600] } }, 'HVC_FRAME_UNSUPPORTED', 'frame');
    expectRefusal(doc, 'route_duct', { ...ductCall, frame: 'R', from: { point: [0, 0, 2600, 9] } }, 'HVC_FRAME_UNSUPPORTED', 'frame');
    expectRefusal(
      doc,
      'route_duct',
      { ...ductCall, frame: 'R', from: { point: [0, 0, 2600], direction: [1, 0, 0, 0] } },
      'HVC_FRAME_UNSUPPORTED',
    );
    expectRefusal(
      doc,
      'route_containment',
      { ...trayCall, frame: 'R', from: { point: [0, 0, 4000, 1] } },
      'ELC_FRAME_UNSUPPORTED',
      'frame',
    );
    expectRefusal(
      doc,
      'route_containment',
      { ...trayCall, frame: 'R', from: { point: [0, 0, 4000], direction: [1, 0] } },
      'ELC_FRAME_UNSUPPORTED',
    );
    expectRefusal(routeBase(), 'route_duct', { ...ductCall, from: { point: [0, 0, 2600, 9] } }, 'HVC_ROUTE_INVALID');
  });

  it('refusals of the active frame carry no frame path; units are checked before the frame', () => {
    const aln = apply(routeBase(), 'define_alignment_frame', { name: 'A' });
    const active = apply(aln, 'set_active_coordinate_system', { frame: 'A' });
    expect(paths(execute(active, 'route_duct', ductCall))).toEqual([]);
    expect(paths(execute(active, 'route_containment', trayCall))).toEqual([]);
    expect(paths(execute(active, 'route_pipe', pipeCall(active)))).toEqual([]);
    expect(paths(execute(aln, 'route_containment', { ...trayCall, frame: 'A' }))).toEqual(['frame']);
    expect(paths(execute(aln, 'route_duct', { ...ductCall, frame: 'A' }))).toEqual(['frame']);
    const inches: CadDocument = { ...active, units: 'in' };
    expect(execute(inches, 'route_containment', trayCall).error?.code).toBe('ELC_UNITS_UNSUPPORTED');
    expect(execute(inches, 'route_duct', ductCall).error?.code).toBe('HVC_UNITS_UNSUPPORTED');
    expect(execute(inches, 'route_pipe', pipeCall(inches)).error?.code).toBe('RTE_UNITS_UNSUPPORTED');
  });
});

describe('frame conversion helpers on a frame with no world position', () => {
  const basisOf = (): RouteBasis => {
    const found = routeFrame(withFrame(90), 'R');
    if (!('basis' in found) || found.basis === null) throw new Error('no basis');
    const { input } = found.basis;
    const frame = input.frame as NonNullable<typeof input.frame>;
    return { ...found.basis, input: { ...input, frame: { ...frame, toWorld: () => null } } };
  };

  it('framePipeParams refuses a start, end, via or branch point that has no world position, naming the frame', () => {
    const basis = basisOf();
    const legs = [{ direction: '+X' as const }];
    const shape = { legs: legs.map((leg) => ({ ...leg, length: 1 })) };
    for (const params of [
      { from: { point: [0, 0, 0] }, ...shape },
      { from: { portId: 'A' }, to: { point: [0, 0, 0] }, ...shape },
      { from: { portId: 'A' }, via: [[0, 0, 0]], ...shape },
      { from: { onRun: { runId: 'r', at: { point: [0, 0, 0] } } }, ...shape },
    ])
      expect(framePipeParams(basis, params)).toContain('no world position');
  });

  it('framedRoute passes a port start through and refuses a point with no world position', () => {
    const basis = basisOf();
    const legs = [{ direction: '+X' as const, length: 1 }];
    expect(framedRoute(basis, { from: { point: [0, 0, 0] }, legs })).toContain('no world position');
    const world = routeFrame(withFrame(90), 'R');
    const real = 'basis' in world ? world.basis : null;
    const port = framedRoute(real as RouteBasis, { from: { direction: [1, 0, 0] }, legs });
    expect(port).toMatchObject({ start: undefined, params: { from: { direction: [0, 1, 0] }, legs: [{ direction: '+Y' }] } });
  });
});
