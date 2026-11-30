/** The job.json of an explicit job carries the shell options of set_explicit_controls (RS-PHY19). */
import { describe, expect, it } from 'vitest';
import { buildExplicitJob } from '@cae/index';
import { must, barModel } from '../../tests/unit/cae/explicit/support';
import { explicitJobFiles } from '../src/native/explicitJobFiles';

const model = barModel({ size: 5 });
const plate = must(model.doc, 'add_box', { size: [50, 50, 2], position: [-20, -20, -10], anchor: 'min' });
const plateId = plate.affected[0] ?? '';
let base = must(plate.document, 'assign_material', { materialName: 'steel_like', entityIds: [plateId] }).document;
base = must(base, 'set_part_idealization', { analysisId: model.analysisId, entityId: plateId }).document;
base = must(base, 'set_explicit_shell', { analysisId: model.analysisId, entityId: plateId, shell: true, points: 2 }).document;

function jobJson(extra: Record<string, unknown>, device: 'cpu' | 'gpu' = 'cpu'): Record<string, unknown> {
  const doc = must(base, 'set_explicit_controls', {
    analysisId: model.analysisId,
    endTime: { value: 1e-4, unit: 's' },
    historyInterval: { value: 1e-6, unit: 's' },
    mesh: { kind: 'structured_hex', size: 10 },
    ...extra,
  }).document;
  const built = buildExplicitJob(doc, model.analysisId, null);
  if (!built.ok) throw new Error(built.message);
  return JSON.parse(String(explicitJobFiles(built.job, device)['job.json'])) as Record<string, unknown>;
}

describe('explicitJobFiles shell options', () => {
  it('writes the options that were set and nothing for the ones left at the solver default', () => {
    expect(jobJson({ shellThicknessChange: true, shellRoundedEdges: false, shellWarping: false }, 'gpu')).toMatchObject({
      shell4: 'shell4.u32',
      shellThicknessChange: true,
      shellRoundedEdges: false,
      shellWarping: false,
      device: 'gpu',
    });
    const unset = jobJson({});
    expect(unset['shell4']).toBe('shell4.u32');
    for (const key of ['shellThicknessChange', 'shellRoundedEdges', 'shellWarping']) expect(unset).not.toHaveProperty(key);
  });
});

describe('explicitJobFiles on a case without shell parts', () => {
  it('writes no shell options even when they were set', () => {
    const doc = must(model.doc, 'set_explicit_controls', {
      analysisId: model.analysisId,
      endTime: { value: 1e-4, unit: 's' },
      historyInterval: { value: 1e-6, unit: 's' },
      mesh: { kind: 'structured_hex', size: 10 },
      shellThicknessChange: true,
      shellRoundedEdges: true,
    }).document;
    const built = buildExplicitJob(doc, model.analysisId, null);
    if (!built.ok) throw new Error(built.message);
    const json = JSON.parse(String(explicitJobFiles(built.job, 'cpu')['job.json'])) as Record<string, unknown>;
    expect(json).not.toHaveProperty('shell4');
    for (const key of ['shellThicknessChange', 'shellRoundedEdges', 'shellWarping']) expect(json).not.toHaveProperty(key);
  });
});
