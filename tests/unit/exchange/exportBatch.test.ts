/** export_batch (EN12): several exports in one call, per-job validation, partial failure, file bundle. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { CommandResult } from '@core/commands/types';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { expectPure } from '../../helpers/expectNoOp';

interface BatchData {
  files: Array<{ fileName: string; text?: string; base64?: string }>;
  jobs: Array<{ index: number; command: string; status: string; fileNames: string[]; summary: string; code?: string }>;
  exportedCount: number;
  failedCount: number;
  skippedCount: number;
}

function model(): { doc: CadDocument; a: string; b: string; line: string } {
  let doc = createEmptyDocument();
  doc = execute(doc, 'add_box', { size: [10, 10, 10] }).document;
  doc = execute(doc, 'add_box', { size: [5, 5, 5], position: [50, 0, 0] }).document;
  const line = execute(doc, 'draw_polyline', {
    points: [
      [0, 0],
      [10, 0],
    ],
  });
  const [a, b] = line.document.order as [string, string];
  return { doc: line.document, a, b, line: line.affected[0] as string };
}
const dataOf = (result: CommandResult): BatchData => result.data as BatchData;

describe('export_batch', () => {
  it('runs several formats and selections and returns every file in job order', () => {
    const { doc, a, b, line } = model();
    const result = execute(doc, 'export_batch', {
      jobs: [
        { command: 'export_stl', params: { entityIds: [a] }, fileName: 'a.stl' },
        { command: 'export_stl', params: { entityIds: [b], format: 'binary' }, fileName: 'b.stl' },
        { command: 'export_obj', fileName: 'all.obj' },
        { command: 'export_dxf', params: { ids: [line] } },
        { command: 'export_gltf', params: { binary: true }, fileName: 'scene.glb' },
      ],
    });
    expect(result.rejected).toBeUndefined();
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    const data = dataOf(result);
    expect(data.files.map((f) => f.fileName)).toEqual(['a.stl', 'b.stl', 'all.obj', 'all.mtl', 'dxf-4.dxf', 'scene.glb']);
    expect(data.files[0]?.text).toContain('solid');
    expect(data.files[1]?.base64).toBeTruthy();
    expect(data.files[2]?.text).toContain('mtllib all.mtl');
    expect(data.files[3]?.text).toContain('newmtl');
    expect(data.files[4]?.text).toContain('LINE');
    expect(data.files[5]?.base64).toBeTruthy();
    expect(data).toMatchObject({ exportedCount: 5, failedCount: 0, skippedCount: 0 });
    expect(result.summary).toContain('5 of 5 job(s) exported 6 file(s)');
    expectPure(doc, () => execute(doc, 'export_batch', { jobs: [{ command: 'export_stl' }] }));
  });

  it('one export of the selection per job: useSelection reads the document selection', () => {
    const { doc, b } = model();
    const result = execute({ ...doc, selection: [b] }, 'export_batch', {
      jobs: [
        { command: 'export_stl', params: { useSelection: true } },
        { command: 'export_svg', params: { useSelection: true } },
      ],
    });
    const data = dataOf(result);
    expect(data.jobs.map((j) => j.status)).toEqual(['exported', 'failed']);
    expect(data.jobs[1]?.code).toBe('EXPORT_SELECTION_EMPTY');
  });

  it('partial failure: failed jobs are reported, the others still export', () => {
    const { doc, a } = model();
    const result = execute(doc, 'export_batch', {
      jobs: [
        { command: 'export_step_ap242', fileName: 'a.stp' },
        { command: 'export_stl', params: { entityIds: [a], format: 'nope' }, fileName: 'bad.stl' },
        { command: 'export_stl', params: { entityIds: [a] }, fileName: 'ok.stl' },
      ],
    });
    const data = dataOf(result);
    expect(data.jobs.map((j) => j.status)).toEqual(['failed', 'failed', 'exported']);
    expect(data.files.map((f) => f.fileName)).toEqual(['ok.stl']);
    expect(data).toMatchObject({ exportedCount: 1, failedCount: 2 });
    expect(result.summary).toContain('2 failed');
  });

  it('stopOnError skips the jobs after the first failure', () => {
    const { doc } = model();
    const result = execute(doc, 'export_batch', {
      stopOnError: true,
      jobs: [{ command: 'export_stl' }, { command: 'export_step_ap242' }, { command: 'export_svg' }],
    });
    expect(dataOf(result).jobs.map((j) => j.status)).toEqual(['exported', 'failed', 'skipped']);
    expect(result.summary).toContain('1 skipped');
  });

  it('refuses when every job failed, naming the first', () => {
    const { doc } = model();
    const result = execute(doc, 'export_batch', { jobs: [{ command: 'export_step_ap242' }, { command: 'export_iges' }] });
    expect(result.rejected).toBe(true);
    expect(result.error?.code).toBe('EXPORT_BATCH_FAILED');
    expect(result.document).toBe(doc);
  });

  it.each([
    ['empty jobs', { jobs: [] }],
    ['too many jobs', { jobs: Array.from({ length: 51 }, (_, i) => ({ command: 'export_stl', fileName: `f${i}.stl` })) }],
    ['a path in fileName', { jobs: [{ command: 'export_stl', fileName: '../x.stl' }] }],
    ['a leading dot', { jobs: [{ command: 'export_stl', fileName: '.x.stl' }] }],
    [
      'a duplicate fileName',
      {
        jobs: [
          { command: 'export_stl', fileName: 'x.stl' },
          { command: 'export_dxf', fileName: 'X.STL' },
        ],
      },
    ],
    [
      'an obj mtl clash',
      {
        jobs: [
          { command: 'export_obj', fileName: 'x.obj' },
          { command: 'export_stl', fileName: 'x.mtl' },
        ],
      },
    ],
  ])('refuses %s before running anything', (_label, params) => {
    const { doc } = model();
    const result = execute(doc, 'export_batch', params);
    expect(result.rejected).toBe(true);
    expect(result.error?.code).toBe('EXPORT_BATCH_INVALID');
    expect(result.document).toBe(doc);
  });

  it('refuses a command that is not an export of the batch list', () => {
    const { doc } = model();
    const result = execute(doc, 'export_batch', { jobs: [{ command: 'add_box' }] });
    expect(result.rejected).toBe(true);
  });

  it('runs exact jobs when a kernel is present', async () => {
    const { fakeXdeKernel } = await import('../../helpers/fakeXdeKernel');
    const { doc } = model();
    const ctx = { ...defaultContext(), kernel: fakeXdeKernel({}).kernel };
    const data = dataOf(execute(doc, 'export_batch', { jobs: [{ command: 'export_step_ap242', fileName: 'm.stp' }] }, ctx));
    expect(data.files[0]?.fileName).toBe('m.stp');
    expect(data.files[0]?.text).toBeTruthy();
  });

  it('a job whose result carries no file is failed (EXPORT_BATCH_NO_PAYLOAD)', () => {
    const { doc } = model();
    const empty = createEmptyDocument();
    const result = execute(empty, 'export_batch', {
      jobs: [{ command: 'export_stl' }, { command: 'export_3mf', params: { toFile: true } }],
    });
    expect(dataOf(result).jobs[1]?.status).toBe('failed');
    expect(doc).toBeDefined();
  });
});
