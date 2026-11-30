/**
 * 12 CFD M3b the flow surface: `cfd_solve` stores the joined `LLSG` file (STL triangles + Cp / p per triangle) tagged with its result and names
 * it in data.surfaceFile; `cfd_surface` returns it by hash for the overlay and the viewport; a surface the join refuses is a note, never a failed
 * solve; every refusal of a query (no result, stale) applies; the file route serves LLSG files.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { FlowFileOwner } from '@core/model/flowFiles';
import { parseSurfaceFile } from '@aero/index';
import { cfdFileStore, MAX_CFD_FILE_BYTES } from '../src/cfd/fileStore';
import { runCfdSolve } from '../src/cfd/flowSolve';
import { storeSurfaceFile } from '../src/cfd/flowSurfaceStore';
import { runCfdSurface } from '../src/cfd/flowSurfaceQuery';
import { createFeArtifactStore, type FeArtifactCache } from '../src/fea/artifactStore';
import { runNativeTool } from '../src/native/tools';
import { stlAndFieldBytes } from '../../tests/helpers/cfdFiles';
import { fakeRunner, hostOf, sphereModel } from './cfdTestSupport';

let dir = '';
let store: FeArtifactCache;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'llull-cfd-surface-'));
  store = createFeArtifactStore(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const solve = async (
  surfaceFields?: readonly string[],
): Promise<{ host: ReturnType<typeof hostOf>; runner: ReturnType<typeof fakeRunner>; solved: Awaited<ReturnType<typeof runCfdSolve>> }> => {
  const host = hostOf(sphereModel(), store);
  const runner = fakeRunner(surfaceFields === undefined ? {} : { surfaceFields });
  const solved = await runCfdSolve('re100', {}, host, { store, runner });
  return { host, runner, solved };
};

describe('cfd_solve stores the surface file', () => {
  it('names it in data.surfaceFile, tagged with the recorded result, decodable, in world metres', async () => {
    const { host, solved } = await solve(['cp', 'p']);
    expect(solved.isError).toBe(false);
    const data = solved.data as { surfaceFile: { sha256: string; bytes: number }; record: unknown };
    const files = cfdFileStore(store.directory);
    const resultsHash = host.current().cfd?.results['re100']?.resultsHash as string;
    expect(files.owners(data.surfaceFile.sha256)).toEqual([{ resultsHash, kind: 'surface' } satisfies FlowFileOwner]);
    expect(files.ownedBy(resultsHash, 'surface')).toBe(data.surfaceFile.sha256);
    const bytes = files.get(data.surfaceFile.sha256) as Buffer;
    expect(bytes.length).toBe(data.surfaceFile.bytes);
    const surface = parseSurfaceFile(new Uint8Array(bytes));
    expect(typeof surface).not.toBe('string');
    const file = surface as Exclude<typeof surface, string>;
    expect(file.fields.map((field) => field.name)).toEqual(['cp', 'p']);
    // a unit sphere: every vertex is 0.5 m from the centre whatever the case frame
    const radii = Array.from({ length: 30 }, (_, k) =>
      Math.hypot(file.positions[3 * k] ?? 0, file.positions[3 * k + 1] ?? 0, file.positions[3 * k + 2] ?? 0),
    );
    radii.forEach((radius) => expect(radius).toBeGreaterThan(0.4));
    radii.forEach((radius) => expect(radius).toBeLessThan(0.6));
  });

  it('records the solve and notes why there is no surface when the solver file does not join', async () => {
    const { host, solved } = await solve();
    expect(solved.isError).toBe(false);
    expect(solved.data).toMatchObject({ surfaceNote: expect.stringContaining('not an LLSF') });
    expect(solved.data).not.toHaveProperty('surfaceFile');
    expect(host.current().cfd?.results['re100']?.verified).toBe(true);
  });

  it('answers a note, not a file, for a bundle with no usable solver surface', () => {
    const stored = storeSurfaceFile(
      { stl: new Uint8Array(84 + 50), frame: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } } as never,
      { surfaceBase64: '' } as never,
      'a'.repeat(64),
      dir,
    );
    expect(stored.file).toBeNull();
    expect(stored.note).toContain('no surface file');
  });
});

describe('cfd_surface', () => {
  it('returns the stored file with the field ranges, through the native tool entry', async () => {
    const { host } = await solve(['cp', 'p']);
    const deps = { store, runner: fakeRunner() };
    const outcome = await runNativeTool('cfd_surface', { caseId: 're100' }, host, deps);
    expect(outcome).toMatchObject({ isError: false, changed: false });
    const data = outcome?.data as {
      file: { sha256: string };
      triangles: number;
      fields: { name: string; min: number; max: number }[];
      resultsHash: string;
    };
    expect(data.fields.map((field) => field.name)).toEqual(['cp', 'p']);
    expect(data.fields[0]?.min).toBe(0);
    expect(data.triangles).toBeGreaterThan(10);
    expect(cfdFileStore(store.directory).get(data.file.sha256)).not.toBeNull();
    expect(outcome?.summary).toContain('surface triangles');
  });

  it('refuses without caseId, an unknown case, no result, a result without a surface file and a stale case, by code', async () => {
    const model = sphereModel();
    const host = hostOf(model, store);
    const deps = { store, runner: fakeRunner() };
    expect(runCfdSurface({}, host, deps)).toMatchObject({ isError: true, data: { code: 'CFD_PARAM_INVALID' } });
    expect(runCfdSurface({ caseId: 'nope' }, host, deps)).toMatchObject({ data: { code: 'CFD_CASE_NOT_FOUND' } });
    expect(runCfdSurface({ caseId: 're100' }, host, deps)).toMatchObject({ data: { code: 'CFD_NO_RESULT' } });
    await runCfdSolve('re100', {}, host, { store, runner: fakeRunner() });
    expect(runCfdSurface({ caseId: 're100' }, host, deps)).toMatchObject({ isError: true, data: { code: 'CFD_RESULT_MISSING' } });
    const surfaced = hostOf(sphereModel(), store);
    await runCfdSolve('re100', {}, surfaced, { store, runner: fakeRunner({ surfaceFields: ['cp'] }) });
    expect(runCfdSurface({ caseId: 're100' }, surfaced, deps).isError).toBe(false);
    const changed = execute(surfaced.current(), 'update_cfd_case', { caseId: 're100', quality: 'draft' }, defaultContext());
    surfaced.set(changed.document);
    expect(runCfdSurface({ caseId: 're100' }, surfaced, deps)).toMatchObject({ data: { code: 'CFD_RESULT_STALE' } });
  });

  it('refuses a damaged file and an undecodable one', async () => {
    const host = hostOf(sphereModel(), store);
    const deps = { store, runner: fakeRunner() };
    await runCfdSolve('re100', {}, host, { store, runner: fakeRunner({ surfaceFields: ['cp'] }) });
    const resultsHash = host.current().cfd?.results['re100']?.resultsHash as string;
    const files = cfdFileStore(store.directory);
    const sha = files.ownedBy(resultsHash, 'surface') as string;
    const junk = files.put(Buffer.from('LLSG-not-a-surface-file'));
    files.tag(junk, resultsHash, 'surface');
    rmSync(files.pathOf(sha) as string);
    const answer = runCfdSurface({ caseId: 're100' }, host, deps);
    expect(['CFD_SOLVER_FAILED', 'CFD_RESULT_MISSING']).toContain((answer.data as { code: string }).code);
    expect(answer.isError).toBe(true);
    rmSync(files.pathOf(junk) as string);
    expect(runCfdSurface({ caseId: 're100' }, host, deps)).toMatchObject({ data: { code: 'CFD_RESULT_MISSING' } });
  });
});

describe('hardening of the surface store and query', () => {
  it('turns a throwing store into a note, never a failed solve', () => {
    const blocked = path.join(dir, 'not-a-directory');
    writeFileSync(blocked, 'x');
    const { stl, fields } = stlAndFieldBytes([[0, 0, 0, 1, 0, 0, 0, 1, 0]], [{ name: 'cp', values: [1] }]);
    const stored = storeSurfaceFile(
      { stl, frame: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } } as never,
      { surfaceBase64: Buffer.from(fields).toString('base64') } as never,
      'a'.repeat(64),
      blocked,
    );
    expect(stored.file).toBeNull();
    expect(stored.note).toContain('no surface file: ');
  });

  it('reads the owner from the reverse index, and refuses an indexed file above the cap unread', async () => {
    const host = hostOf(sphereModel(), store);
    await runCfdSolve('re100', {}, host, { store, runner: fakeRunner({ surfaceFields: ['cp'] }) });
    const resultsHash = host.current().cfd?.results['re100']?.resultsHash as string;
    const files = cfdFileStore(store.directory);
    const sha = files.ownedBy(resultsHash, 'surface') as string;
    expect(readFileSync(path.join(files.directory, `${resultsHash}.surface`), 'utf8')).toBe(sha);
    const deps = { store, runner: fakeRunner() };
    truncateSync(files.pathOf(sha) as string, MAX_CFD_FILE_BYTES + 1);
    expect(runCfdSurface({ caseId: 're100' }, host, deps)).toMatchObject({ isError: true, data: { code: 'CFD_FILE_TOO_LARGE' } });
  });
});

describe('the CFD file store owners', () => {
  it('lists no owner of a bad hash, ignores unknown kinds, and finds none for an unknown result', () => {
    const files = cfdFileStore(dir);
    expect(files.owners('x')).toEqual([]);
    expect(files.ownedBy('x', 'surface')).toBeNull();
    expect(files.ownedBy('c'.repeat(64), 'surface')).toBeNull();
    const hash = files.put(Buffer.from('LLSG1'));
    files.tag(hash, 'c'.repeat(64), 'surface');
    files.tag(hash, 'c'.repeat(64), 'surface');
    expect(files.owners(hash)).toHaveLength(1);
    expect(files.ownedBy('c'.repeat(64), 'slice')).toBeNull();
    expect(files.ownedBy('c'.repeat(64), 'surface')).toBe(hash);
  });
});
