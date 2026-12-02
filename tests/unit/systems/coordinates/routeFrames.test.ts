/** Active / explicit coordinate frame on the routing commands (route_pipe, route_duct, route_containment): points and compass legs follow axis-aligned frames. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { getElectrical } from '@aec/systems/electrical/model';
import { apply, expectRefusal } from '../../../helpers/commandAssertions';
import { ductCall, pipeCall, routeBase, trayCall } from './frameFixtures';

const pipePoints = (doc: CadDocument): number[][] => {
  const run = doc.plant?.piping?.runs[doc.plant.piping.runOrder.at(-1) as string];
  return [run?.start.point, ...(run?.pis ?? []), run?.end.point] as unknown as number[][];
};
const ductRun = (doc: CadDocument): { start: number[]; legs: Array<{ direction: unknown; length: number }> } =>
  Object.values(doc.systems?.['hvac']?.['runs'] as Record<string, never>)[0] as never;
const trayRun = (doc: CadDocument): { start: number[]; legs: Array<{ direction: unknown }> } =>
  Object.values(getElectrical(doc).runs)[0] as unknown as { start: number[]; legs: Array<{ direction: unknown }> };

describe('routing in a frame', () => {
  const rotated = (): CadDocument =>
    apply(routeBase(), 'define_coordinate_system', { name: 'P90', origin: [1000, 2000, 0], rotationDegCcw: 90 });

  it('route_pipe: start point and compass legs follow a 90 degree frame; the summary and data say so', () => {
    const doc = apply(rotated(), 'set_active_coordinate_system', { frame: 'P90' });
    const result = execute(doc, 'route_pipe', pipeCall(doc));
    expect(result.rejected, result.summary).toBeUndefined();
    const pts = pipePoints(result.document);
    // local +X -> world +Y, local +Y -> world -X
    expect(pts[0]).toEqual([1000, 2000, 0]);
    expect(pts[1]?.map(Math.round)).toEqual([1000, 5000, 0]);
    expect(pts[2]?.map(Math.round)).toEqual([-1000, 5000, 0]);
    expect(result.summary).toContain('the active system');
    expect((result.data as { inputFrame: { startWorld: number[]; source: string } }).inputFrame).toMatchObject({
      startWorld: [1000, 2000, 0],
      source: 'active',
    });
  });

  it('explicit frame wins, "world" bypasses, no active frame is byte-identical', () => {
    const doc = routeBase();
    const plain = execute(doc, 'route_pipe', pipeCall(doc));
    const withFrameDefined = rotated();
    const same = execute(withFrameDefined, 'route_pipe', pipeCall(doc));
    expect(same.summary.replace(/run-[\d.]+/, 'R')).toBe(plain.summary.replace(/run-[\d.]+/, 'R'));
    expect(pipePoints(same.document)).toEqual(pipePoints(plain.document));
    const active = apply(withFrameDefined, 'set_active_coordinate_system', { frame: 'P90' });
    const bypass = execute(active, 'route_pipe', { ...pipeCall(doc), frame: 'world' });
    expect(bypass.summary.replace(/run-[\d.]+/, 'R')).toBe(plain.summary.replace(/run-[\d.]+/, 'R'));
    expect((plain.data as Record<string, unknown>)['inputFrame']).toBeUndefined();
    const aft = apply(active, 'define_ship_frames', { name: 'AFT', spacingMm: 700, axes: { x: 'aft' } });
    const explicit = execute(aft, 'route_pipe', { ...pipeCall(doc), frame: 'AFT' });
    expect(pipePoints(explicit.document)[1]).toEqual([-3000, 0, 0]);
    expect(explicit.summary).toContain('frame AFT');
    expect(explicit.summary).not.toContain('active system');
  });

  it('converts to / via points and direction vectors; a branch start converts its legs', () => {
    const doc = rotated();
    const via = execute(doc, 'route_pipe', {
      ...pipeCall(doc),
      frame: 'P90',
      legs: [{ direction: [1, 0, 0], length: 3000 }],
      via: [[3000, 2000, 0]],
      to: { point: [3000, 3000, 0] },
    });
    expect(via.rejected, via.summary).toBeUndefined();
    expect(pipePoints(via.document).map((p) => p.map(Math.round))).toEqual([
      [1000, 2000, 0],
      [1000, 5000, 0],
      [-2000, 5000, 0],
    ]);
  });

  it('route_duct: ship frame label "Fr40" as the first coordinate, legs along the frame', () => {
    const doc = apply(routeBase(), 'define_ship_frames', { name: 'HULL', spacingMm: 700, axes: { x: 'aft' } });
    const result = execute(doc, 'route_duct', { ...ductCall, frame: 'HULL', from: { point: ['Fr40', 0, 2600], direction: [1, 0, 0] } });
    expect(result.rejected, result.summary).toBeUndefined();
    const run = ductRun(result.document);
    expect(run.start).toEqual([-28000, 0, 2600]);
    expect(run.legs[0]?.direction).toEqual('-X');
    expect(result.summary).toContain('frame HULL');
    expect((result.data as { inputFrame: { startWorld: number[] } }).inputFrame.startWorld).toEqual([-28000, 0, 2600]);
    expectRefusal(routeBase(), 'route_duct', { ...ductCall, from: { point: ['Fr40', 0, 2600] } }, 'HVC_ROUTE_INVALID');
    expectRefusal(doc, 'route_duct', { ...ductCall, frame: 'HULL', from: { point: ['Zz9', 0, 0] } }, 'HVC_FRAME_UNSUPPORTED');
  });

  it('route_containment: active frame converts the start and the legs', () => {
    const doc = apply(rotated(), 'set_active_coordinate_system', { frame: 'P90' });
    const result = execute(doc, 'route_containment', trayCall);
    expect(result.rejected, result.summary).toBeUndefined();
    const run = trayRun(result.document);
    expect(run.start).toEqual([1000, 2000, 4000]);
    expect(run.legs[0]?.direction).toEqual('+Y');
    expect(result.summary).toContain('the active system');
    const plain = execute(routeBase(), 'route_containment', trayCall);
    expect(trayRun(plain.document).legs[0]?.direction).toEqual('+X');
  });

  it('a map frame with scale 1 takes metre points; every unsupported frame is refused by name', () => {
    const map = apply(routeBase(), 'define_map_conversion', {
      eastings: 100,
      northings: 200,
      height: 5,
      xAxisAbscissa: 0,
      xAxisOrdinate: 1,
    });
    const ok = execute(map, 'route_pipe', { ...pipeCall(map), frame: 'map', from: { point: [100, 200, 5] } });
    expect(ok.rejected, ok.summary).toBeUndefined();
    expect(pipePoints(ok.document)[0]).toEqual([0, 0, 0]);
    expect(pipePoints(ok.document)[1]).toEqual([0, -3000, 0]);
    const scaled = apply(routeBase(), 'define_map_conversion', { eastings: 0, northings: 0, scale: 2 });
    expectRefusal(scaled, 'route_pipe', { ...pipeCall(scaled), frame: 'map' }, 'RTE_FRAME_UNSUPPORTED', 'frame');
    const tilted = apply(routeBase(), 'define_coordinate_system', { name: 'T', origin: [0, 0, 0], rotationDegCcw: 30 });
    expectRefusal(tilted, 'route_pipe', { ...pipeCall(tilted), frame: 'T' }, 'RTE_FRAME_UNSUPPORTED');
    expectRefusal(tilted, 'route_duct', { ...ductCall, frame: 'T' }, 'HVC_FRAME_UNSUPPORTED');
    expectRefusal(tilted, 'route_containment', { ...trayCall, frame: 'T' }, 'ELC_FRAME_UNSUPPORTED');
    const aln = apply(routeBase(), 'define_alignment_frame', { name: 'A' });
    const activeAln = apply(aln, 'set_active_coordinate_system', { frame: 'A' });
    const refused = expectRefusal(activeAln, 'route_pipe', pipeCall(aln), 'RTE_FRAME_UNSUPPORTED', 'frame');
    expect(refused.summary).toContain('the active frame A is an alignment frame');
    expectRefusal(activeAln, 'route_duct', ductCall, 'HVC_FRAME_UNSUPPORTED');
    expectRefusal(activeAln, 'route_containment', trayCall, 'ELC_FRAME_UNSUPPORTED');
    expectRefusal(routeBase(), 'route_pipe', { ...pipeCall(routeBase()), frame: 'nope' }, 'RTE_FRAME_UNSUPPORTED');
    expect(execute(activeAln, 'route_pipe', { ...pipeCall(aln), frame: 'world' }).rejected).toBeUndefined();
  });
});
