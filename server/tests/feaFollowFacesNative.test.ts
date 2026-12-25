/**
 * Supports, loads and heat conditions follow their faces (audit U-09): the native kernel names each face, the names are recorded with the condition and its points
 * are put back on the same faces when the part is resized, moved, or its history replayed. Skipped without llull-kernel.
 */

import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { GeometryKernel } from '@core/geometry/kernel';
import { setGeometryKernel } from '@core/geometry/kernel';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument, type Vec3 } from '@core/model/types';
import type { FeaTarget } from '@core/model/feaTarget';
import { installDefaultPlugins } from '@app/plugins';
import type { IsolatedKernel } from '../src/kernel/isolatedKernel';
import { createNativeTestKernel, describeNative } from './kernelTestSupport';

describeNative('study conditions follow their faces', () => {
  let kernel: IsolatedKernel & GeometryKernel;
  let doc: CadDocument;
  let box = '';
  let study = '';

  const run = (name: string, params: Record<string, unknown>): string => {
    const done = execute(doc, name, params);
    expect(done.rejected, done.summary).not.toBe(true);
    doc = done.document;
    return done.affected[0] ?? '';
  };
  const targetOf = (id: string): FeaTarget => {
    const found = doc.analysis?.cases[study];
    const target = found?.constraints[id]?.target ?? found?.loads[id]?.target;
    if (target === undefined) throw new Error(`no condition ${id}`);
    return target;
  };
  const pointOf = (id: string): Vec3 => targetOf(id).facesNear![0]!;

  beforeAll(() => {
    installDefaultPlugins();
    kernel = createNativeTestKernel();
    setGeometryKernel(kernel);
  }, 120_000);
  afterAll(() => {
    setGeometryKernel(null);
    kernel.dispose();
  });
  beforeEach(() => {
    doc = createEmptyDocument();
    box = run('add_box', { size: [100, 20, 10], position: [0, 0, 0], anchor: 'min' });
    study = run('create_analysis', { name: 'arm', analysisType: 'static' });
    run('set_part_idealization', { analysisId: study, entityId: box });
  });

  const support = (point: Vec3): string =>
    run('add_fea_constraint', { analysisId: study, name: 'held', kind: 'fixed', target: { entityId: box, facesNear: [point] } });
  const force = (point: Vec3): string =>
    run('add_fea_load', {
      analysisId: study,
      name: 'push',
      kind: 'force',
      vector: [0, 0, -10],
      target: { entityId: box, facesNear: [point] },
    });

  it('records one name per face, with the step', () => {
    const load = force([100, 8, 4]);
    expect(targetOf(load).faceNames).toHaveLength(1);
    expect(doc.featureHistory.at(-1)?.params).toMatchObject({ faceNames: targetOf(load).faceNames });
  });

  it('a longer part carries its end load along; the held face stays', () => {
    run('set_parameter', { name: 'length', expression: '100' });
    run('edit_step_params', {
      stepId: doc.featureHistory[0]!.id,
      params: { size: ['=length', 20, 10], position: [0, 0, 0], anchor: 'min' },
    });
    const held = support([0, 10, 5]);
    const load = force([100, 8, 4]);
    run('set_parameter', { name: 'length', expression: '160' });
    expect(pointOf(load)[0]).toBeCloseTo(160, 9);
    expect(pointOf(held)[0]).toBeCloseTo(0, 9);
  });

  it('an edited step in the history does the same on replay', () => {
    const load = force([100, 8, 4]);
    run('edit_step_params', { stepId: doc.featureHistory[0]!.id, params: { size: [160, 20, 10], position: [0, 0, 0], anchor: 'min' } });
    expect(pointOf(load)[0]).toBeCloseTo(160, 9);
  });

  it('a moved part keeps its conditions', () => {
    const held = support([0, 10, 5]);
    run('move_entities', { ids: [box], delta: [0, 0, 50] });
    expect(pointOf(held)[2]).toBeGreaterThan(50);
    expect(pointOf(held)[2]).toBeLessThan(60);
  });

  it('a face that is gone is said, and its point kept', () => {
    const tool = run('add_box', { size: [20, 40, 8], position: [-10, -10, 6], anchor: 'min' });
    const toolStep = doc.featureHistory.at(-1)!.id;
    const cut = run('boolean', { op: 'subtract', a: run('add_box', { size: [100, 20, 10], position: [0, 0, 0], anchor: 'min' }), b: tool });
    run('set_part_idealization', { analysisId: study, entityId: cut });
    const load = run('add_fea_load', {
      analysisId: study,
      name: 'push',
      kind: 'pressure',
      magnitude: 1,
      target: { entityId: cut, facesNear: [[50, 10, 10]] },
    });
    run('edit_step_params', { stepId: toolStep, params: { size: [120, 40, 8], position: [-10, -10, 6], anchor: 'min' } });
    expect(pointOf(load)).toEqual([50, 10, 10]);
    const checked = execute(doc, 'check_analysis', { analysisId: study }).data as { items: { code: string; ids: string[] }[] };
    expect(checked.items.find((item) => item.code === 'FEA_TARGET_FACE_LOST')?.ids).toEqual([load, cut]);
  });
});
