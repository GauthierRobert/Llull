/**
 * `.llullz` "Save with results" (FEA spec TR-FEA-05 / §6): round trip through the cache, determinism, tamper / missing / bomb refusals, the CLI verbs.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { serializeDocument } from '@core/commands/persistence/serialization';
import type { FeTableArtifact } from '@core/model/analysis';
import { createEmptyDocument } from '@core/model/types';
import { canonicalJson } from '@lib/canonicalJson';
import { zipStore } from '@lib/zip';
import { unzip } from '@lib/zipRead';
import { createFeArtifactStore } from '../src/fea/artifactStore';
import { openResultsBundle, referencedArtifactHashes, writeResultsBundle } from '../src/fea/resultsBundle';
import { sha256Hex } from '../src/sha256';
import { EXIT_COMMAND_ERROR, EXIT_OK, EXIT_USAGE, runCli, type CliIo } from '../src/cli/main';

let root = '';
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'llull-llullz-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const table = (n: number): FeTableArtifact =>
  ({ kind: 'fe_table', rows: Array.from({ length: n }, (_, i) => [i, i * 2]) }) as unknown as FeTableArtifact;

/** A document file whose raw JSON names `hashes` as result hashes (the pack reads the references from the file, as saved). */
function documentFile(name: string, hashes: readonly string[]): string {
  const json: Record<string, unknown> = JSON.parse(serializeDocument(createEmptyDocument()));
  json['analysis'] = { cases: hashes.map((h, i) => ({ id: `an-${i}`, results: { resultsHash: h, inputHash: 'f'.repeat(64) } })) };
  const file = path.join(root, name);
  writeFileSync(file, JSON.stringify(json));
  return file;
}

function setup(): {
  store: ReturnType<typeof createFeArtifactStore>;
  hashes: string[];
  doc: string;
  other: ReturnType<typeof createFeArtifactStore>;
} {
  const store = createFeArtifactStore(path.join(root, 'cache-a'), { LLULL_FEA_MEMORY_MB: '0' });
  const hashes = [store.put(table(3)), store.put(table(5))];
  return {
    store,
    hashes,
    doc: documentFile('part.llull', hashes),
    other: createFeArtifactStore(path.join(root, 'cache-b'), { LLULL_FEA_MEMORY_MB: '0' }),
  };
}

describe('.llullz results bundle', () => {
  it('round trips: save with results, empty cache, open: artifacts restored, document byte-identical', () => {
    const { store, hashes, doc, other } = setup();
    const out = path.join(root, 'part.llullz');
    const saved = writeResultsBundle({ document: doc, out, store });
    expect(saved).toMatchObject({ ok: true, missing: [] });
    expect(referencedArtifactHashes(JSON.parse(readFileSync(doc, 'utf8')))).toEqual([...hashes].sort());
    const target = path.join(root, 'opened', 'part.llull');
    const opened = openResultsBundle({ archive: out, documentOut: target, store: other });
    expect(opened).toMatchObject({ ok: true, restored: [...hashes].sort(), alreadyPresent: [] });
    expect(readFileSync(target)).toEqual(readFileSync(doc));
    for (const h of hashes) expect(other.getAny(h)).toEqual(store.getAny(h));
    const again = openResultsBundle({ archive: out, documentOut: target, store: other, overwrite: true });
    expect(again).toMatchObject({ ok: true, restored: [], alreadyPresent: [...hashes].sort() });
  });

  it('is deterministic: the same document and cache give byte-identical archives', () => {
    const { store, doc } = setup();
    const a = path.join(root, 'a.llullz');
    const b = path.join(root, 'b.llullz');
    writeResultsBundle({ document: doc, out: a, store });
    writeResultsBundle({ document: doc, out: b, store });
    expect(readFileSync(a)).toEqual(readFileSync(b));
  });

  it('reports a referenced artifact the cache lacks, and still saves the rest', () => {
    const { store, hashes, other } = setup();
    const ghost = 'a'.repeat(64);
    const doc = documentFile('ghost.llull', [...hashes, ghost]);
    const out = path.join(root, 'ghost.llullz');
    const saved = writeResultsBundle({ document: doc, out, store });
    expect(saved).toMatchObject({ ok: true, missing: [ghost] });
    expect(openResultsBundle({ archive: out, documentOut: path.join(root, 'g.llull'), store: other })).toMatchObject({
      ok: true,
      missing: [ghost],
    });
  });

  it('refuses a tampered artifact by name, leaving the cache and target untouched', () => {
    const { store, hashes, doc, other } = setup();
    const out = path.join(root, 'part.llullz');
    writeResultsBundle({ document: doc, out, store });
    const victim = [...hashes].sort()[0] ?? '';
    const entries = unzip(readFileSync(out), { maxRatio: 1 });
    const forged = entries.map((e) =>
      e.name === `artifacts/${victim}.json.gz` ? { ...e, data: gzipSync(canonicalJson({ ...table(3), rows: [[9, 9]] })) } : e,
    );
    const manifestIndex = forged.findIndex((e) => e.name === 'llullz.json');
    // 1) the manifest still carries the old entry hash: refused as a checksum mismatch naming the artifact
    const target = path.join(root, 'forged.llull');
    writeFileSync(path.join(root, 'forged.llullz'), zipStore(forged));
    const refused = openResultsBundle({ archive: path.join(root, 'forged.llullz'), documentOut: target, store: other });
    expect(refused).toMatchObject({ ok: false, code: 'LLZ_CHECKSUM' });
    expect(refused.ok ? '' : refused.message).toContain(victim);
    // 2) the forger also fixes the manifest: the content no longer hashes to the entry name
    const manifest = JSON.parse(Buffer.from(forged[manifestIndex]?.data ?? new Uint8Array()).toString('utf8')) as {
      artifacts: { hash: string; sha256: string; bytes: number }[];
    };
    const fixed = forged.find((e) => e.name === `artifacts/${victim}.json.gz`)?.data ?? new Uint8Array();
    for (const a of manifest.artifacts) if (a.hash === victim) Object.assign(a, { sha256: sha256Hex(fixed), bytes: fixed.length });
    forged[manifestIndex] = { name: 'llullz.json', data: Buffer.from(canonicalJson(manifest)) };
    writeFileSync(path.join(root, 'forged2.llullz'), zipStore(forged));
    const second = openResultsBundle({ archive: path.join(root, 'forged2.llullz'), documentOut: target, store: other });
    expect(second).toMatchObject({ ok: false, code: 'LLZ_CHECKSUM' });
    expect(second.ok ? '' : second.message).toContain('does not hash to its name');
    expect(existsSync(target)).toBe(false);
    expect(other.getAny(victim)).toBeNull();
  });

  it('refuses a tampered document, a stray entry, a plain pack and a non-zip', () => {
    const { store, doc, other } = setup();
    const out = path.join(root, 'part.llullz');
    writeResultsBundle({ document: doc, out, store });
    const entries = unzip(readFileSync(out), { maxRatio: 1 });
    const open = (name: string, list: typeof entries): string => {
      const archive = path.join(root, name);
      writeFileSync(archive, zipStore(list));
      const result = openResultsBundle({ archive, documentOut: path.join(root, `${name}.llull`), store: other });
      return result.ok ? 'ok' : result.code;
    };
    expect(
      open(
        'doc.llullz',
        entries.map((e) => (e.name === 'document.llull' ? { ...e, data: Buffer.from(`${Buffer.from(e.data).toString()} `) } : e)),
      ),
    ).toBe('LLZ_CHECKSUM');
    expect(open('stray.llullz', [...entries, { name: '../evil', data: Buffer.from('x') }])).toBe('LLZ_INVALID');
    expect(
      open(
        'nomanifest.llullz',
        entries.filter((e) => e.name !== 'llullz.json'),
      ),
    ).toBe('LLZ_INVALID');
    writeFileSync(path.join(root, 'junk.llullz'), 'not a zip');
    expect(
      openResultsBundle({ archive: path.join(root, 'junk.llullz'), documentOut: path.join(root, 'j.llull'), store: other }),
    ).toMatchObject({ ok: false, code: 'LLZ_INVALID' });
  });

  it('refuses oversize, too many entries and an expansion bomb', () => {
    const { store, doc, other } = setup();
    const out = path.join(root, 'part.llullz');
    writeResultsBundle({ document: doc, out, store });
    const documentOut = path.join(root, 'cap.llull');
    expect(openResultsBundle({ archive: out, documentOut, store: other, maxBytes: 100 })).toMatchObject({
      ok: false,
      code: 'LLZ_TOO_LARGE',
    });
    expect(openResultsBundle({ archive: out, documentOut, store: other, maxEntries: 2 })).toMatchObject({
      ok: false,
      code: 'LLZ_TOO_MANY_ENTRIES',
    });
    expect(writeResultsBundle({ document: doc, out: path.join(root, 'small.llullz'), store, maxBytes: 10 })).toMatchObject({
      ok: false,
      code: 'LLZ_TOO_LARGE',
    });
    expect(writeResultsBundle({ document: doc, out: path.join(root, 'few.llullz'), store, maxEntries: 3 })).toMatchObject({
      ok: false,
      code: 'LLZ_TOO_MANY_ENTRIES',
    });
    // an artifact whose gzip inflates ~1000x: a valid-hash zip bomb
    const bomb = { kind: 'fe_table', rows: [], pad: 'a'.repeat(50 * 1024 * 1024) };
    const hash = sha256Hex(canonicalJson(bomb));
    const gz = gzipSync(canonicalJson(bomb));
    const bombDoc = documentFile('bomb.llull', [hash]);
    const documentBytes = readFileSync(bombDoc);
    const manifest = canonicalJson({
      format: 'llullz',
      version: 1,
      document: { name: 'document.llull', bytes: documentBytes.length, sha256: sha256Hex(documentBytes) },
      artifacts: [{ hash, kind: 'fe_table', bytes: gz.length, sha256: sha256Hex(gz) }],
      aliases: [],
      missing: [],
    });
    const archive = path.join(root, 'bomb.llullz');
    writeFileSync(
      archive,
      zipStore([
        { name: 'llullz.json', data: Buffer.from(manifest) },
        { name: 'document.llull', data: documentBytes },
        { name: `artifacts/${hash}.json.gz`, data: gz },
      ]),
    );
    expect(openResultsBundle({ archive, documentOut, store: other })).toMatchObject({ ok: false, code: 'LLZ_EXPANSION' });
    expect(other.getAny(hash)).toBeNull();
  });

  it('refuses to replace an existing document without --force and reports an unreadable one', () => {
    const { store, doc, other } = setup();
    const out = path.join(root, 'part.llullz');
    writeResultsBundle({ document: doc, out, store });
    expect(openResultsBundle({ archive: out, documentOut: doc, store: other })).toMatchObject({ ok: false, code: 'LLZ_EXISTS' });
    writeFileSync(path.join(root, 'bad.llull'), 'nope');
    expect(writeResultsBundle({ document: path.join(root, 'bad.llull'), out: path.join(root, 'x.llullz'), store })).toMatchObject({
      ok: false,
      code: 'LLZ_DOCUMENT_UNREADABLE',
    });
    expect(existsSync(path.join(root, 'x.llullz'))).toBe(false);
  });
});

function cli(): { io: CliIo; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
      readStdin: () => Promise.resolve(''),
      env: {},
      prepareKernel: () => Promise.resolve(),
    },
    out,
    err,
  };
}

describe('llull pack / unpack .llullz', () => {
  it('saves with results and opens them into another cache; a plain .zip pack is unchanged', async () => {
    const { store, doc } = setup();
    const out = path.join(root, 'cli.llullz');
    const packed = cli();
    expect(await runCli(['pack', out, '--doc', doc, '--fea-store', store.directory], packed.io)).toBe(EXIT_OK);
    expect(packed.out.join('')).toContain('2 result artifact(s)');
    const target = path.join(root, 'restored.llull');
    const opened = cli();
    const fresh = path.join(root, 'cache-c');
    expect(await runCli(['unpack', out, '--to', target, '--fea-store', fresh], opened.io)).toBe(EXIT_OK);
    expect(opened.out.join('')).toContain('restored 2 result artifact(s)');
    expect(readFileSync(target)).toEqual(readFileSync(doc));
    const again = cli();
    expect(await runCli(['unpack', out, '--to', target, '--fea-store', fresh], again.io)).toBe(EXIT_COMMAND_ERROR);
    expect(again.err.join('')).toContain('LLZ_EXISTS');
    const plain = cli();
    expect(await runCli(['pack', path.join(root, 'plain.zip'), '--doc', doc, '--store', path.join(root, 'scans')], plain.io)).toBe(EXIT_OK);
    expect(plain.out.join('')).not.toContain('result artifact');
    const bad = cli();
    expect(await runCli(['pack', out, '--doc', doc, '--max-entries', 'x'], bad.io)).toBe(EXIT_USAGE);
  });
});
