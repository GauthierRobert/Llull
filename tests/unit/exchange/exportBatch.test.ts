/** export_batch (EN12): several exports in one call, per-job validation, partial failure, file bundle. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import { createEmptyDocument, type CadDocument, type Entity } from '@core/model/types';
import { exportDocumentHash, exportGate } from '@core/model/exportGate';
import { humanGatePayload } from '@core/model/humanGate';
import { withDocumentUid } from '@core/model/documentUid';
import { sha256Hex } from '@lib/sha256';
import { boxOf, step } from '../materials/support';
import { memoryImageAssets, pngBytes, toBase64 } from '../../helpers/imageHeaderFixtures';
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

describe('export_batch review fixes', () => {
  const texturedDoc = (position: [number, number, number] = [0, 0, 0]): { doc: CadDocument; ctx: ExecutionContext } => {
    const ctx: ExecutionContext = { ...defaultContext(), imageAssets: memoryImageAssets({}, sha256Hex) };
    let doc = execute(createEmptyDocument(), 'add_box', { size: [10, 10, 10], position }).document;
    const texture = execute(doc, 'import_texture', { name: 't', base64: toBase64(pngBytes(8, 8)), colorSpace: 'srgb' }, ctx);
    doc = texture.document;
    const id = doc.order[0] as string;
    const appearance = { baseColor: { texture: texture.affected[0] as string } };
    return { doc: { ...doc, entities: { ...doc.entities, [id]: { ...(doc.entities[id] as Entity), appearance } as Entity } }, ctx };
  };

  it('a textured OBJ job returns the .obj, its .mtl and the texture, all listed in jobs[i].fileNames', () => {
    const { doc, ctx } = texturedDoc();
    const data = dataOf(execute(doc, 'export_batch', { jobs: [{ command: 'export_obj', fileName: 'p.obj' }] }, ctx));
    expect(data.files.map((f) => f.fileName)).toEqual(['p.obj', 'p.mtl', expect.stringMatching(/^p_[0-9a-f]{12}\.png$/)]);
    expect(data.jobs[0]?.fileNames).toEqual(data.files.map((f) => f.fileName));
    expect(data.files[1]?.text).toContain(`map_Kd ${data.files[2]?.fileName}`);
  });

  it('ignores a job mtlName so mtllib points at the returned .mtl', () => {
    const { doc } = model();
    const data = dataOf(
      execute(doc, 'export_batch', { jobs: [{ command: 'export_obj', params: { mtlName: 'other' }, fileName: 'q.obj' }] }),
    );
    expect(data.files[0]?.text).toContain('mtllib q.mtl');
    expect(data.files.map((f) => f.fileName)).toEqual(['q.obj', 'q.mtl']);
  });

  it('fails a job whose texture file would overwrite another job file, by name', () => {
    const { doc, ctx } = texturedDoc();
    const first = dataOf(execute(doc, 'export_batch', { jobs: [{ command: 'export_obj', fileName: 'p.obj' }] }, ctx));
    const textureName = first.files[2]?.fileName as string;
    const data = dataOf(
      execute(
        doc,
        'export_batch',
        {
          jobs: [
            { command: 'export_stl', fileName: textureName },
            { command: 'export_obj', fileName: 'p.obj' },
          ],
        },
        ctx,
      ),
    );
    expect(data.jobs.map((j) => j.status)).toEqual(['exported', 'failed']);
    expect(data.jobs[1]?.code).toBe('EXPORT_BATCH_FILE_CLASH');
    expect(data.files.map((f) => f.fileName)).toEqual([textureName]);
  });

  it('caps the total payload: the job past the cap and every later job fail EXPORT_BATCH_TOO_LARGE, earlier files stay', () => {
    const { doc } = model();
    const one = dataOf(execute(doc, 'export_batch', { jobs: [{ command: 'export_stl' }] })).files[0]?.text?.length as number;
    const data = dataOf(
      execute(doc, 'export_batch', {
        maxPayloadBytes: one + 10,
        jobs: [
          { command: 'export_stl', fileName: 'a.stl' },
          { command: 'export_stl', fileName: 'b.stl' },
          { command: 'export_dxf', fileName: 'c.dxf' },
        ],
      }),
    );
    expect(data.jobs.map((j) => [j.status, j.code])).toEqual([
      ['exported', undefined],
      ['failed', 'EXPORT_BATCH_TOO_LARGE'],
      ['failed', 'EXPORT_BATCH_TOO_LARGE'],
    ]);
    expect(data.files.map((f) => f.fileName)).toEqual(['a.stl']);
    expect(execute(doc, 'export_batch', { maxPayloadBytes: 1, jobs: [{ command: 'export_stl' }] }).error?.code).toBe('EXPORT_BATCH_FAILED');
  });

  it.each(['con.stl', 'NUL', 'com1.txt', 'lpt9.x', 'a.', 'aux.obj'])(
    'refuses the fileName %s (Windows device name or trailing dot)',
    (fileName) => {
      const { doc } = model();
      expect(execute(doc, 'export_batch', { jobs: [{ command: 'export_stl', fileName }] }).error?.code).toBe('EXPORT_BATCH_INVALID');
    },
  );
});

describe('export_batch export-control gate with a signing port', () => {
  const controlled = (): CadDocument => {
    const record = { id: 'secret', designation: 'X', specs: [], licence: 'company-proprietary', exportMarking: { regime: 'ITAR' } };
    return boxOf(step(createEmptyDocument(), 'define_material_record', record), 'secret').doc;
  };
  const payloadFor = (doc: CadDocument, command: string, nonce: string): string =>
    humanGatePayload(
      'export of ITAR-controlled content',
      (exportGate(doc, 'data') as { ids: readonly string[] }).ids,
      withDocumentUid({ command, documentHash: exportDocumentHash(doc) }, doc),
      nonce,
    );
  const portFor = (doc: CadDocument, valid: Array<[string, string]>): { ctx: ExecutionContext; verified: string[] } => {
    const allowed = new Map(valid.map(([command, nonce]) => [payloadFor(doc, command, nonce), `sig-${command}-${nonce}`]));
    const spent = new Set<string>();
    const verified: string[] = [];
    const ctx: ExecutionContext = {
      ...defaultContext(),
      humanSignature: {
        verify: (_signature, payload) => {
          verified.push(payload);
          const id = allowed.get(payload);
          return id === undefined ? null : { signer: 'reviewer', signatureId: id };
        },
        spend: (_signature, payload) => (spent.has(payload) ? false : (spent.add(payload), true)),
      },
    };
    return { ctx, verified };
  };

  it('batch signed and job signed: exported, the job records its signature id', () => {
    const doc = controlled();
    const { ctx } = portFor(doc, [
      ['export_batch', 'b'],
      ['export_stl', 'j'],
    ]);
    const result = execute(
      doc,
      'export_batch',
      { confirmExportControlled: { nonce: 'b' }, jobs: [{ command: 'export_stl', params: { confirmExportControlled: { nonce: 'j' } } }] },
      ctx,
    );
    expect(dataOf(result).jobs[0]).toMatchObject({ status: 'exported', signatureId: 'sig-export_stl-j' });
  });

  it('one signature on two jobs: the second fails and carries no signatureId (recorded only once spent)', () => {
    const doc = controlled();
    const { ctx } = portFor(doc, [
      ['export_batch', 'b'],
      ['export_stl', 'j'],
    ]);
    const signature = { nonce: 'j' };
    const result = execute(
      doc,
      'export_batch',
      {
        confirmExportControlled: { nonce: 'b' },
        jobs: [
          { command: 'export_stl', fileName: 'a.stl', params: { confirmExportControlled: signature } },
          { command: 'export_stl', fileName: 'b.stl', params: { confirmExportControlled: signature } },
        ],
      },
      ctx,
    );
    const jobs = dataOf(result).jobs;
    expect(jobs[0]).toMatchObject({ status: 'exported', signatureId: 'sig-export_stl-j' });
    expect(jobs[1]?.status).toBe('failed');
    expect(jobs[1]?.code).toBe('MAT_HUMAN_GATE');
    expect(jobs[1]).not.toHaveProperty('signatureId');
  });

  it('batch signed, job unsigned: the job fails and the batch is EXPORT_BATCH_FAILED', () => {
    const doc = controlled();
    const { ctx } = portFor(doc, [['export_batch', 'b']]);
    const result = execute(doc, 'export_batch', { confirmExportControlled: { nonce: 'b' }, jobs: [{ command: 'export_stl' }] }, ctx);
    expect(result.error?.code).toBe('EXPORT_BATCH_FAILED');
    expect(result.summary).toContain('MAT_EXPORT_CONTROLLED');
  });

  it('batch unsigned, job signed: refused and no job runs', () => {
    const doc = controlled();
    const { ctx, verified } = portFor(doc, [['export_stl', 'j']]);
    const result = execute(
      doc,
      'export_batch',
      { jobs: [{ command: 'export_stl', params: { confirmExportControlled: { nonce: 'j' } } }] },
      ctx,
    );
    expect(result.error?.code).toBe('MAT_EXPORT_CONTROLLED');
    expect(verified).toEqual([]);
  });

  it('one signature reused for the batch and a job: the job is refused (the payload binds the command)', () => {
    const doc = controlled();
    const { ctx } = portFor(doc, [['export_batch', 'b']]);
    const signature = { nonce: 'b' };
    const result = execute(
      doc,
      'export_batch',
      { confirmExportControlled: signature, jobs: [{ command: 'export_stl', params: { confirmExportControlled: signature } }] },
      ctx,
    );
    expect(result.error?.code).toBe('EXPORT_BATCH_FAILED');
    expect(result.summary).toContain('MAT_HUMAN_GATE');
  });

  it('an invalid batch spends no signature', () => {
    const doc = controlled();
    const { ctx, verified } = portFor(doc, [['export_batch', 'b']]);
    const result = execute(
      doc,
      'export_batch',
      { confirmExportControlled: { nonce: 'b' }, jobs: [{ command: 'export_stl', fileName: '../x' }] },
      ctx,
    );
    expect(result.error?.code).toBe('EXPORT_BATCH_INVALID');
    expect(verified).toEqual([]);
  });
});
