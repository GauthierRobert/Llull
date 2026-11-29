/** `llull` CLI pure helpers: argv parsing, params sources, catalog views, file payload extraction. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs, { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import { booleanFlag, missingValueFlag, paramsSource, parseArgv, stringFlag } from '../src/cli/argv';
import { describeCommand, listCatalog, searchCatalog, shortDescription, suggestNames, toolsetCounts } from '../src/cli/catalog';
import { filesOfData, saveDataFiles, withoutPayloads, withSaveDefaults } from '../src/cli/saveFiles';
import { imageDataUrl, resolveFileRefs, withModuleFiles } from '../src/cli/fileParams';
import { execute, listCommands } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { exchangeToolDefinitions } from '../src/cli/exchange';
import { paramsLines } from '../src/cli/describeSchema';
import { runCli, type CliIo } from '../src/cli/main';
import type { ParamsSchema } from '@core/commands/types';

describe('parseArgv', () => {
  it('splits positionals, value flags, boolean flags and --k=v', () => {
    const parsed = parseArgv(['exec', 'add_box', '--doc', 'a.json', '--json', 'size=[1,1,1]', '--save=x.stl']);
    expect(parsed.positionals).toEqual(['exec', 'add_box', 'size=[1,1,1]']);
    expect(stringFlag(parsed, 'doc')).toBe('a.json');
    expect(stringFlag(parsed, 'save')).toBe('x.stl');
    expect(booleanFlag(parsed, 'json')).toBe(true);
    expect(booleanFlag(parsed, 'quiet')).toBe(false);
  });

  it('treats -h as --help, -- as end of flags, and a trailing value flag as true', () => {
    const parsed = parseArgv(['-h', 'run', '--', '--literal', '--doc']);
    expect(booleanFlag(parsed, 'help')).toBe(true);
    expect(parsed.positionals).toEqual(['run', '--literal', '--doc']);
    expect(stringFlag(parseArgv(['--doc']), 'doc')).toBeUndefined();
    expect(booleanFlag(parseArgv(['--json=false']), 'json')).toBe(false);
  });
});

describe('paramsSource', () => {
  it('parses key=value pairs as JSON when possible', () => {
    expect(paramsSource(['size=[1,2,3]', 'name=lid', 'n=4', 'on=true'])).toEqual({
      kind: 'pairs',
      params: { size: [1, 2, 3], name: 'lid', n: 4, on: true },
    });
    expect(paramsSource([])).toEqual({ kind: 'pairs', params: {} });
  });

  it('recognises a JSON literal, @file and stdin', () => {
    expect(paramsSource(['{"a":1}'])).toEqual({ kind: 'json', text: '{"a":1}' });
    expect(paramsSource(['@p.json'])).toEqual({ kind: 'file', path: 'p.json' });
    expect(paramsSource(['-'])).toEqual({ kind: 'stdin' });
  });

  it('keeps string-typed keys raw', () => {
    expect(paramsSource(['name=123', 'n=123'], new Set(['name']))).toEqual({ kind: 'pairs', params: { name: '123', n: 123 } });
  });

  it('finds a value flag given without its value', () => {
    expect(missingValueFlag(parseArgv(['exec', 'x', '--save']))).toBe('save');
    expect(missingValueFlag(parseArgv(['--server', '--json']))).toBe('server');
    expect(missingValueFlag(parseArgv(['--save', 'a.stl', '--json']))).toBeUndefined();
  });

  it('rejects a token that is not key=value', () => {
    expect(() => paramsSource(['width', '10'])).toThrow(/not key=value/);
  });
});

describe('fileParams', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

  it('sniffs png / jpeg from magic bytes and rejects anything else', () => {
    expect(imageDataUrl(png, 'a')).toBe(`data:image/png;base64,${png.toString('base64')}`);
    expect(imageDataUrl(jpeg, 'b')).toMatch(/^data:image\/jpeg;base64,/);
    expect(() => imageDataUrl(Buffer.from('GIF89a'), 'c.gif')).toThrow(/c\.gif is not a PNG/);
  });

  it('replaces only top-level "@img:" strings of an object', () => {
    const read = (file: string): Buffer => (file === 'scan.jpg' ? jpeg : png);
    const resolved = resolveFileRefs({ dataUrl: '@img:scan.jpg', name: 'scan', nested: { dataUrl: '@img:x.png' }, n: 2 }, read) as Record<
      string,
      unknown
    >;
    expect(resolved['dataUrl']).toMatch(/^data:image\/jpeg;base64,/);
    expect(resolved['name']).toBe('scan');
    expect(resolved['nested']).toEqual({ dataUrl: '@img:x.png' });
    expect(resolved['n']).toBe(2);
    expect(resolveFileRefs(['@img:a.png'], read)).toEqual(['@img:a.png']);
    expect(resolveFileRefs(null, read)).toBeNull();
  });

  it('replaces top-level "@text:" strings with the file text', () => {
    const text = 'add_box b size=[1,1,1] # é\n';
    const read = (file: string): Buffer => Buffer.from(file === 'part.lld' ? text : '', 'utf8');
    expect(resolveFileRefs({ source: '@text:part.lld', set: { w: 1 } }, read)).toEqual({ source: text, set: { w: 1 } });
  });
});

describe('export_obj --save', () => {
  it('names the material library after the target and writes it beside the .obj', () => {
    expect(withSaveDefaults('export_obj', {}, 'out/My Plant.obj')).toEqual({ mtlName: 'My_Plant' });
    expect(withSaveDefaults('export_obj', { mtlName: 'lib' }, 'a.obj')).toEqual({ mtlName: 'lib' });
    expect(withSaveDefaults('export_obj', {}, 'a.txt')).toEqual({});
    const dir = mkdtempSync(path.join(tmpdir(), 'obj-save-'));
    const data = { format: 'obj', text: '# c\nmtllib plant.mtl\no a\nusemtl m_ff0000', mtl: 'newmtl m_ff0000\nKd 1 0 0' };
    const saved = saveDataFiles(data, path.join(dir, 'plant.obj'));
    expect(saved.map((f) => path.basename(f.path)).sort()).toEqual(['plant.mtl', 'plant.obj']);
    expect(readFileSync(path.join(dir, 'plant.mtl'), 'utf8')).toContain('newmtl m_ff0000');
    expect(readFileSync(path.join(dir, 'plant.obj'), 'utf8')).toContain('mtllib plant.mtl');
    expect(JSON.stringify(withoutPayloads(data))).not.toContain('newmtl');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('export_obj --save with textures and export_batch --save (EN12)', () => {
  it('writes the texture images named by textureFiles beside the .obj and never prints their bytes', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'obj-tex-'));
    const png = Buffer.from([137, 80, 78, 71]);
    const data = {
      format: 'obj',
      text: 'mtllib plant.mtl\no a',
      mtl: 'newmtl m\nmap_Kd plant_abc.png',
      textureFiles: [
        { fileName: 'plant_abc.png', base64: png.toString('base64') },
        { fileName: '../evil.png', base64: png.toString('base64') },
        { fileName: 'con.png', base64: png.toString('base64') },
        { fileName: '.hidden.png', base64: png.toString('base64') },
      ],
    };
    const saved = saveDataFiles(data, path.join(dir, 'plant.obj'));
    expect(saved.map((f) => path.basename(f.path)).sort()).toEqual(['plant.mtl', 'plant.obj', 'plant_abc.png']);
    expect(readFileSync(path.join(dir, 'plant_abc.png'))).toEqual(png);
    expect(JSON.stringify(withoutPayloads(data))).not.toContain(png.toString('base64'));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('saves every file of an export_batch result into the target directory', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'batch-save-'));
    const doc = execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1] }).document;
    const result = execute(doc, 'export_batch', {
      jobs: [
        { command: 'export_stl', fileName: 'a.stl' },
        { command: 'export_stl', params: { format: 'binary' }, fileName: 'b.stl' },
        { command: 'export_obj', fileName: 'c.obj' },
      ],
    });
    const out = path.join(dir, 'out');
    const saved = saveDataFiles(result.data, out);
    expect(saved.map((f) => path.basename(f.path)).sort()).toEqual(['a.stl', 'b.stl', 'c.mtl', 'c.obj']);
    expect(readFileSync(path.join(out, 'a.stl'), 'utf8')).toContain('solid');
    expect(readFileSync(path.join(out, 'b.stl')).length).toBe(84 + 12 * 50);
    expect(readFileSync(path.join(out, 'c.obj'), 'utf8')).toContain('mtllib c.mtl');
    expect(JSON.stringify(withoutPayloads(result.data))).not.toContain('facet normal');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('saveDataFiles with module files', () => {
  it('writes data.modules next to the design file, and withoutPayloads elides their text', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lld-save-'));
    const data = {
      text: 'use "a/b.lld" as b',
      fileName: 'top.lld',
      modules: [
        { path: 'a/b.lld', text: 'module b() {\n}\n' },
        { path: '../evil.lld', text: 'x' },
      ],
    };
    const saved = saveDataFiles(data, path.join(dir, 'top.lld'));
    expect(saved.map((f) => path.relative(dir, f.path)).sort()).toEqual(['a/b.lld', 'evil.lld', 'top.lld']);
    expect(readFileSync(path.join(dir, 'a', 'b.lld'), 'utf8')).toBe('module b() {\n}\n');
    expect(JSON.stringify(withoutPayloads(data))).not.toContain('module b()');
    expect(saveDataFiles({ text: 'x', modules: 'no' }, path.join(dir, 'solo.lld'))).toHaveLength(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('withModuleFiles', () => {
  let dir: string;
  let raw: { source: string };
  let resolved: { source: string };
  beforeAll(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lld-modules-')));
    fs.mkdirSync(path.join(dir, 'designs', 'sub'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'outside'));
    const top =
      'use "fan.lld" as f\nuse "./sub//stage.lld" as s\nuse "../secret.lld" as x\nuse "/etc/y.lld" as y\nuse "gone.lld" as g\nuse "link.lld" as l\nuse "big.lld" as b\n# use "commented.lld" as c\n';
    fs.writeFileSync(path.join(dir, 'designs', 'top.lld'), top);
    fs.writeFileSync(path.join(dir, 'designs', 'fan.lld'), 'module fan() {\n  use "sub/stage.lld" as inner\n}\n');
    fs.writeFileSync(path.join(dir, 'designs', 'sub', 'stage.lld'), 'module stage() {\n}\n');
    fs.writeFileSync(path.join(dir, 'outside', 'secret.lld'), 'module secret() {\n}\n');
    fs.writeFileSync(path.join(dir, 'designs', 'big.lld'), 'x'.repeat(4 * 262_144 + 1));
    fs.symlinkSync(path.join(dir, 'outside', 'secret.lld'), path.join(dir, 'designs', 'link.lld'));
    raw = { source: `@text:${path.join(dir, 'designs', 'top.lld')}` };
    resolved = { source: top };
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('adds the files its use lines name, transitively, skipping unsafe, symlinked-out, oversized and unreadable paths', () => {
    const out = withModuleFiles('apply_design', raw, resolved) as { modules: Record<string, string> };
    expect(Object.keys(out.modules).sort()).toEqual(['fan.lld', 'sub/stage.lld']);
    expect(out.modules['sub/stage.lld']).toBe('module stage() {\n}\n');
    expect(withModuleFiles('expand_design', raw, resolved)).toHaveProperty('modules');
  });

  it('leaves other commands, inline sources, explicit modules and file-less designs alone', () => {
    expect(withModuleFiles('add_box', raw, resolved)).toBe(resolved);
    expect(withModuleFiles('apply_design', { source: 'use "fan.lld" as f' }, resolved)).toBe(resolved);
    expect(withModuleFiles('apply_design', null, resolved)).toBe(resolved);
    expect(withModuleFiles('apply_design', raw, null)).toBeNull();
    const explicit = { ...resolved, modules: { 'fan.lld': 'x' } };
    expect(withModuleFiles('apply_design', raw, explicit)).toBe(explicit);
    const plain = { source: 'add_box b size=[1,1,1]' };
    expect(withModuleFiles('apply_design', raw, plain)).toBe(plain);
    expect(withModuleFiles('apply_design', { source: '@text:/no/such/dir/x.lld' }, plain)).toBe(plain);
  });
});

describe('catalog', () => {
  it('lists every registry command and exchange tool exactly once, filterable by toolset', () => {
    const all = listCatalog();
    expect(all).toHaveLength(listCommands().length + exchangeToolDefinitions().length);
    expect(new Set(all.map((entry) => entry.name)).size).toBe(all.length);
    const twoD = listCatalog('2d');
    expect(twoD.length).toBeGreaterThan(0);
    expect(twoD.every((entry) => entry.toolset === '2d')).toBe(true);
    expect(toolsetCounts().reduce((sum, c) => sum + c.commands, 0)).toBe(all.length);
  });

  it('searches the catalog (the removed search_tools meta-tool is gone)', () => {
    const hits = searchCatalog('fillet edge', 5);
    expect(hits[0]?.name).toBe('fillet_edge');
    expect(searchCatalog('search tools toolset', 20).map((h) => h.name)).not.toContain('search_tools');
  });

  it('describes a command with its params, and null for an unknown one', () => {
    const described = describeCommand('add_box');
    expect(described?.text).toMatch(/- size \(number\[\], required\)/);
    expect(described?.json).toMatchObject({ name: 'add_box', toolset: '3d' });
    expect(describeCommand('nope')).toBeNull();
    expect(suggestNames('add_bx')).toContain('add_box');
  });

  it('shortens descriptions to the first sentence, capped', () => {
    expect(shortDescription('One. Two.')).toBe('One.');
    expect(shortDescription('x'.repeat(300))).toHaveLength(110);
  });
});

describe('saveFiles', () => {
  const dir = (): string => mkdtempSync(path.join(tmpdir(), 'llull-cli-save-'));

  it('extracts base64, text and multi-file payloads', () => {
    expect(filesOfData({ stlBase64: Buffer.from('ab').toString('base64') })[0]?.bytes.toString()).toBe('ab');
    expect(filesOfData({ text: 'code', fileName: 'm.py' })).toEqual([{ name: 'm.py', bytes: Buffer.from('code') }]);
    expect(filesOfData({ files: [{ name: 'a.nc1', content: 'A' }, { name: 'b.nc1', content: 'B' }, 3] })).toHaveLength(2);
    expect(filesOfData({ count: 1 })).toEqual([]);
    expect(filesOfData('text')).toEqual([]);
  });

  it('saves the csv table of a report, and prefers another payload when the result carries both', () => {
    const root = dir();
    const saved = saveDataFiles(
      { kind: 'line_list', columns: ['lineNumber'], rows: [], csv: 'lineNumber\nJC-1002-250\n' },
      path.join(root, 'lines.csv'),
    );
    expect(readFileSync(saved[0]?.path ?? '', 'utf8')).toBe('lineNumber\nJC-1002-250\n');
    expect(filesOfData({ text: 'sheet', csv: 'a,b' })[0]?.bytes.toString()).toBe('sheet');
  });

  it('writes one file to a path, several files into a directory', () => {
    const root = dir();
    const single = saveDataFiles({ step: 'ISO-10303' }, path.join(root, 'nested', 'p.step'));
    expect(readFileSync(single[0]?.path ?? '', 'utf8')).toBe('ISO-10303');
    const many = saveDataFiles({ files: [{ name: 'a.nc1', content: 'A' }, { content: 'B' }] }, path.join(root, 'nc'));
    expect(many.map((f) => path.basename(f.path))).toEqual(['a.nc1', 'file-2']);
    const robot = saveDataFiles(
      {
        files: [
          { name: 'r.urdf', content: 'U' },
          { name: 'meshes/base.stl', content: 'S' },
          { name: '../../escape.stl', content: 'E' },
        ],
      },
      path.join(root, 'robot'),
    );
    expect(robot.map((f) => path.relative(root, f.path).replace(/\\/g, '/'))).toEqual([
      'robot/r.urdf',
      'robot/meshes/base.stl',
      'robot/escape.stl',
    ]);
    expect(readFileSync(path.join(root, 'robot', 'meshes', 'base.stl'), 'utf8')).toBe('S');
    const intoDir = saveDataFiles({ text: 'x', fileName: 'm.scad' }, `${root}/`);
    expect(intoDir[0]?.path).toBe(path.join(root, 'm.scad'));
  });

  it('writes data.image (capture_viewport) as the .png and strips it from the printed data', () => {
    const root = dir();
    const bytes = Buffer.from([137, 80, 78, 71, 1, 2, 3]);
    const data = { image: bytes.toString('base64'), width: 1, height: 1, view: 'iso' };
    const [saved] = saveDataFiles(data, path.join(root, 'cap', 'engine.png'));
    expect(readFileSync(saved?.path ?? '')).toEqual(bytes);
    expect(withoutPayloads(data)).toMatchObject({ image: expect.stringContaining('saved'), width: 1 });
  });

  it('rasterizes svg for a .png target and fails clearly without a payload', () => {
    const root = dir();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';
    const [png] = saveDataFiles({ svg, width: 20 }, path.join(root, 'v.png'));
    expect(
      readFileSync(png?.path ?? '')
        .subarray(1, 4)
        .toString(),
    ).toBe('PNG');
    expect(() => saveDataFiles({ count: 1 }, path.join(root, 'x.png'))).toThrow(/no data.svg/);
    const [fallback] = saveDataFiles({ svg: 'not svg', text: 'x' }, path.join(root, 'bad.png'));
    expect(fallback?.path).toBe(path.join(root, 'bad.svg'));
    expect(fallback?.note).toMatch(/rasterizing the svg failed .*saved the \.svg instead/);
    expect(readFileSync(fallback?.path ?? '', 'utf8')).toBe('not svg');
    expect(existsSync(path.join(root, 'bad.png'))).toBe(false);
    expect(() => saveDataFiles({ count: 1 }, path.join(root, 'x.txt'))).toThrow(/no file payload/);
    expect(existsSync(path.join(root, 'x.txt'))).toBe(false);
  });

  it('saves dxf / ifc / step text payloads and civil svg held in data.text (also to .png)', () => {
    const root = dir();
    const [dxf] = saveDataFiles({ partId: 'p', filename: 'p_flat.dxf', dxf: '0\nSECTION' }, path.join(root, 'part.dxf'));
    expect(readFileSync(dxf?.path ?? '', 'utf8')).toBe('0\nSECTION');
    expect(filesOfData({ dxf: 'D', filename: 'a.dxf' })[0]?.name).toBe('a.dxf');
    expect(filesOfData({ ifc: 'ISO-10303-21;' })).toHaveLength(1);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';
    const [png] = saveDataFiles({ text: svg, fileName: 'civil.svg' }, path.join(root, 'civil.png'));
    expect(
      readFileSync(png?.path ?? '')
        .subarray(1, 4)
        .toString(),
    ).toBe('PNG');
    expect(() => saveDataFiles({ text: 'LandXML' }, path.join(root, 'land.png'))).toThrow(/no data.svg/);
  });

  it('picks export_gltf binary from the --save extension unless the caller set it', () => {
    expect(withSaveDefaults('export_gltf', { entityIds: ['a'] }, 'x.glb')).toEqual({ entityIds: ['a'], binary: true });
    expect(withSaveDefaults('export_gltf', {}, 'x.GLTF')).toEqual({ binary: false });
    expect(withSaveDefaults('export_gltf', { binary: false }, 'x.glb')).toEqual({ binary: false });
    expect(withSaveDefaults('export_gltf', {}, 'x.bin')).toEqual({});
    expect(withSaveDefaults('export_gltf', {}, undefined)).toEqual({});
    expect(withSaveDefaults('export_stl', {}, 'x.glb')).toEqual({});
  });

  it('replaces payloads with size markers, recursing into files[]', () => {
    expect(withoutPayloads({ text: 'abc', count: 2, files: [{ content: 'xy', name: 'a' }] })).toEqual({
      text: '<3 chars, saved>',
      count: 2,
      files: [{ content: '<2 chars, saved>', name: 'a' }],
    });
    expect(withoutPayloads(5)).toBe(5);
  });
});

describe('describe prints nested structure', () => {
  const textOf = (name: string): string => describeCommand(name)?.text ?? '';

  it('lists every set_temperature_field source branch with its fields', () => {
    const text = textOf('set_temperature_field');
    expect(text).toMatch(/^ {2}one of:$/m);
    for (const kind of ['uniform', 'expression', 'thermal_result', 'table']) expect(text).toContain(`  - kind:"${kind}"`);
    expect(text).toMatch(/^ {4}- analysisId \(string, required\)/m);
    expect(text).toMatch(/^ {4}- csvSha256 \(string, required\)/m);
    expect(text).toMatch(/^ {6}- unit \(string, required\)/m);
  });

  it('shows the allowable union of compute_margins', () => {
    const text = textOf('compute_margins');
    expect(text).toContain('- allowable ("ftu"|"fty" | object)');
    expect(text).toMatch(/^ {2}one of:$/m);
    expect(text).toMatch(/^ {4}- value \(number, required\)/m);
  });

  it('keeps a simple union on one line (timestepS: "auto" | number)', () => {
    const text = textOf('set_dynamics_solver');
    expect(text).toContain('- timestepS ("auto" | number):');
    expect(text).not.toContain('one of:');
  });

  it('leaves a simple command unchanged', () => {
    const lines = textOf('add_box').split('\n');
    expect(lines).toContain('Params:');
    expect(lines.filter((line) => line.startsWith(' '))).toEqual([]);
    expect(textOf('add_box')).toContain('- size (number[], required): [width, height, depth]');
  });

  it('renders records, discriminated array items, defaults, long enums and the depth cap', () => {
    const deep = (n: number): Record<string, unknown> =>
      n === 0 ? { type: 'string' } : { type: 'object', properties: { next: deep(n - 1) } };
    const schema = {
      type: 'object',
      required: ['basis'],
      properties: {
        basis: {
          type: 'object',
          description: 'By id.',
          additionalProperties: { type: 'object', properties: { kind: { type: 'string', enum: ['a'] } } },
        },
        tags: { type: 'object', additionalProperties: { type: 'number' } },
        parts: {
          type: 'array',
          items: { anyOf: [{ type: 'object', properties: { kind: { const: 'p' }, n: { type: 'number' } } }, { type: 'string' }] },
        },
        mode: { type: 'string', enum: Array.from({ length: 20 }, (_, i) => `m${i}`), default: 'm0' },
        nest: deep(9),
      },
    } as unknown as ParamsSchema;
    const text = paramsLines(schema).join('\n');
    expect(text).toContain('- basis (record<string, object>, required): By id.');
    expect(text).toContain('each value:');
    expect(text).toContain('- kind ("a")');
    expect(text).toContain('- tags (record<string, number>)');
    expect(text).toContain('- parts ((kind:"p" | string)[])');
    expect(text).toContain('  - kind:"p"');
    expect(text).toContain('…(+8)');
    expect(text).toContain('default "m0"');
    expect(text).toContain('…');
  });

  it('prints the raw schema with --json', async () => {
    const out: string[] = [];
    const io: CliIo = {
      stdout: (t) => out.push(t),
      stderr: () => undefined,
      readStdin: () => Promise.resolve(''),
      env: {},
      prepareKernel: () => Promise.resolve(),
      fetchImpl: () => Promise.reject(new Error('offline')),
    };
    await runCli(['describe', 'set_temperature_field', '--json'], io);
    const parsed = JSON.parse(out.join('')) as { params: { properties: { source: { anyOf: unknown[] } } } };
    expect(parsed.params.properties.source.anyOf).toHaveLength(4);
  });
});
