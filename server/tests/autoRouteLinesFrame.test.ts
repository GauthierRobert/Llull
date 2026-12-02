/**
 * `auto_route` with `lines` under a coordinate frame (S3P-CRD-02): the plan and the commit read the same problem. A line in world with
 * `common { frame, keepOutBoxes }` is planned from the request route_lines_order hands back (world, frame "world"), so the native solution's
 * problemHash matches the one auto_route_lines rebuilds. The single-line router is the TypeScript search, so this runs without the native binary.
 */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { CadDocument } from '@core/model/types';
import type { PipingModel, PipeRun } from '@aec/plant/types';
import type { FeaHost, FeaToolResult } from '@protocol/index';
import { runAutoRouteLines } from '../src/native/autoRouteLines';
import type { NativeDeps } from '../src/native/fatigueField';
import { addTie, cs150Line } from '../../tests/unit/plant/piping/rteFixtures';

type Json = Record<string, unknown>;
const piping = (doc: CadDocument): PipingModel => doc.plant?.piping as PipingModel;

function hostOf(start: CadDocument): FeaHost & { doc: () => CadDocument } {
  let doc = start;
  return {
    doc: () => doc,
    getDoc: () => doc,
    applyCommand: (name, params) => {
      const result = execute(doc, name, params, defaultContext());
      if (result.rejected !== true) doc = result.document;
      return { summary: result.summary, affected: result.affected, isError: result.rejected === true, data: result.data };
    },
  };
}

const deps = {} as NativeDeps;

function scene(): { doc: CadDocument; line: Json } {
  const line = cs150Line(150, '2001');
  const a = addTie(line.doc, 'TP-1', [0, 0, 3000], [1, 0, 0], { dn: 150 });
  const b = addTie(a.doc, 'TP-2', [10000, 0, 3000], [-1, 0, 0], { dn: 150 });
  const doc = execute(b.doc, 'define_coordinate_system', { name: 'R', origin: [0, 0, 0], rotationDegCcw: 90 }).document;
  return { doc, line: { lineId: line.lineId, from: { portId: a.id }, to: { portId: b.id } } };
}

const worldBox = { min: [4000, -500, 2500], max: [6000, 500, 3500] };
/** The same box read in R (frame x = world y, frame y = -world x): corners converted, min / max re-taken. */
const frameBox = { min: [-500, -6000, 2500], max: [500, -4000, 3500] };

describe('auto_route lines under a frame', () => {
  it('a world line with common { frame, keepOutBoxes }: the plan routes the request of route_lines_order and the commit agrees', async () => {
    const { doc, line } = scene();
    const seen: Json[] = [];
    const routeLine = (params: Json, _options: unknown, host: FeaHost): Promise<FeaToolResult> => {
      seen.push(params);
      return Promise.resolve(host.applyCommand('auto_route_pipe', params) as FeaToolResult);
    };
    const host = hostOf(doc);
    const result = await runAutoRouteLines(
      { lines: [{ ...line, frame: 'world' }], common: { frame: 'R', keepOutBoxes: [frameBox] } },
      {},
      host,
      deps,
      routeLine,
    );
    expect(result.isError, result.summary).toBe(false);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ frame: 'world', keepOutBoxes: [worldBox] });
    expect(seen[0]).not.toHaveProperty('common');
    const world = hostOf(scene().doc);
    const worldResult = await runAutoRouteLines({ lines: [line], common: { keepOutBoxes: [worldBox] } }, {}, world, deps, routeLine);
    expect(worldResult.isError, worldResult.summary).toBe(false);
    const pisOf = (h: ReturnType<typeof hostOf>): unknown => (piping(h.doc()).runs[piping(h.doc()).runOrder[0] as string] as PipeRun).pis;
    expect(pisOf(host)).toEqual(pisOf(world));
  });

  it('without a frame the line is routed as { ...common, ...line }, unchanged', async () => {
    const { doc, line } = scene();
    const seen: Json[] = [];
    const routeLine = (params: Json, _options: unknown, host: FeaHost): Promise<FeaToolResult> => {
      seen.push(params);
      return Promise.resolve(host.applyCommand('auto_route_pipe', params) as FeaToolResult);
    };
    const result = await runAutoRouteLines({ lines: [line], common: { keepOutBoxes: [worldBox] } }, {}, hostOf(doc), deps, routeLine);
    expect(result.isError, result.summary).toBe(false);
    expect(seen[0]).toEqual({ ...line, keepOutBoxes: [worldBox] });
  });
});
