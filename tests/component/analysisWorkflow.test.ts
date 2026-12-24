import { describe, expect, it } from 'vitest';
import type { AnalysisCase } from '@core/model/analysis';
import { blockingProblems, buildWorkflow } from '@ui/panels/analysis/analysisWorkflow';

const base = {
  id: 'an-1',
  name: 'Bracket',
  type: 'static',
  solver: 'calculix',
  unitSystem: 'N-mm-t-s',
  factors: { ultimate: 1.5, yield: 1 },
  parts: {},
  constraints: {},
  constraintOrder: [],
  loads: {},
  loadOrder: [],
  mesh: {},
  probes: {},
  dispositions: {},
} as unknown as AnalysisCase;

const withSetup = { ...base, parts: { b: { kind: 'solid' } }, constraintOrder: ['c1'], loadOrder: ['l1'] } as unknown as AnalysisCase;
const meshed = { ...withSetup, meshSummary: { nodes: 12345, elements: {} } } as unknown as AnalysisCase;
const statuses = (analysisCase: AnalysisCase, state: string): string =>
  buildWorkflow(analysisCase, state)
    .steps.map((step) => `${step.id}:${step.status}`)
    .join(' ');

describe('buildWorkflow', () => {
  it('walks a static case from the first missing input to the results', () => {
    const empty = buildWorkflow(base, 'unmeshed');
    expect(empty.steps.map((step) => step.id)).toEqual(['parts', 'supports', 'loads', 'mesh', 'solve']);
    expect(empty.next).toMatchObject({ kind: 'command', step: 'parts', command: 'set_part_idealization' });
    const parts = { ...base, parts: { b: { kind: 'solid' } } } as unknown as AnalysisCase;
    expect(buildWorkflow(parts, 'unmeshed').next).toMatchObject({ kind: 'pick', purpose: 'support' });
    expect(buildWorkflow(parts, 'unmeshed', 1)).toMatchObject({ headline: 'What is it made of?', next: { kind: 'material' } });
    const held = { ...parts, constraintOrder: ['c1'] } as unknown as AnalysisCase;
    expect(buildWorkflow(held, 'unmeshed').next).toMatchObject({ kind: 'pick', purpose: 'load' });
    const ready = buildWorkflow(withSetup, 'unmeshed');
    expect(ready.next).toEqual({ kind: 'run', step: 'mesh', label: 'Run the study', tools: ['fea_mesh', 'fea_solve'] });
    expect(ready.headline).toBe('Ready to run.');
    expect(buildWorkflow(meshed, 'meshed').next).toMatchObject({ kind: 'run', step: 'solve', tools: ['fea_solve'] });
    expect(buildWorkflow(meshed, 'meshed').steps[4]?.detail).toBe('12,345 nodes');
    const solved = buildWorkflow({ ...meshed, results: {} } as unknown as AnalysisCase, 'solved');
    expect(solved.next).toMatchObject({ kind: 'results' });
    expect(solved.steps.every((step) => step.status === 'done')).toBe(true);
  });

  it('flags a stale case and offers to run it again; unverifiable artifacts offer nothing', () => {
    const stale = { ...meshed, results: {} } as unknown as AnalysisCase;
    expect(statuses(stale, 'stale')).toBe('parts:done material:done supports:done loads:done mesh:attention solve:attention');
    expect(buildWorkflow(stale, 'stale').next).toMatchObject({ kind: 'run', label: 'Run again' });
    expect(buildWorkflow(stale, 'stale').headline).toBe('The set-up changed since the last solve.');
    expect(buildWorkflow(stale, 'untrusted').next).toBeNull();
    expect(buildWorkflow(stale, 'missing').steps[4]).toMatchObject({ status: 'attention', detail: 'missing' });
  });

  it('adapts the steps to the analysis type', () => {
    const modal = { ...base, type: 'modal', parts: { b: { kind: 'solid' } } } as unknown as AnalysisCase;
    expect(statuses(modal, 'unmeshed')).toBe('parts:done material:done supports:optional mesh:todo solve:todo');
    const heat = { ...base, type: 'heat_steady', thermal: { bcs: {}, bcOrder: [] } } as unknown as AnalysisCase;
    expect(buildWorkflow(heat, 'unmeshed').steps.map((step) => step.id)).toEqual(['parts', 'thermal', 'mesh', 'solve']);
    const heated = { ...heat, parts: { b: { kind: 'solid' } } } as unknown as AnalysisCase;
    expect(buildWorkflow(heated, 'unmeshed').next).toMatchObject({ kind: 'pick', purpose: 'thermal' });
    const thermo = { ...withSetup, type: 'thermo_static', loadOrder: [], thermal: { bcs: {}, bcOrder: [] } } as unknown as AnalysisCase;
    expect(statuses(thermo, 'unmeshed')).toBe(
      'parts:done material:done supports:done loads:optional thermal:optional mesh:todo solve:todo',
    );
  });
});

describe('blockingProblems', () => {
  it('counts the errors a run does not resolve by itself', () => {
    expect(
      blockingProblems([
        { code: 'FEA_MESH_MISSING', severity: 'error' },
        { code: 'FEA_RESULTS_MISSING', severity: 'error' },
        { code: 'FEA_NO_MATERIAL', severity: 'error' },
        { code: 'FEA_POINT_LOAD_SINGULAR', severity: 'warning' },
      ]),
    ).toBe(1);
  });
});
