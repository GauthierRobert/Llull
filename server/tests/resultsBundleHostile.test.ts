/**
 * `.llullz` hostile corpus: mutations of a valid bundle (bit flips, truncation, hostile names, forged manifests / artifacts) are refused with an `LLZ_*`
 * code, never throw, and leave the cache and the target untouched. Also the aliases and the streaming expansion cap.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { serializeDocument } from '@core/commands/persistence/serialization';
import type { FeTableArtifact } from '@core/model/analysis';
import { createEmptyDocument } from '@core/model/types';
import { canonicalJson } from '@lib/canonicalJson';
import { zipStore, type ZipEntry } from '@lib/zip';
import { unzip } from '@lib/zipRead';
import { createFeArtifactStore } from '../src/fea/artifactStore';
import { openResultsBundle, writeResultsBundle } from '../src/fea/resultsBundle';
import { sha256Hex } from '../src/shared/sha256';

let root = '';
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'llull-llullz-h-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const table = (n: number): FeTableArtifact =>
  ({ kind: 'fe_table', rows: Array.from({ length: n }, (_, i) => [i]) }) as unknown as FeTableArtifact;

function documentFile(hashes: readonly string[]): string {
  const json: Record<string, unknown> = JSON.parse(serializeDocument(createEmptyDocument()));
  json['analysis'] = { cases: hashes.map((h, i) => ({ id: `an-${i}`, results: { resultsHash: h } })) };
  const file = path.join(root, 'part.llull');
  writeFileSync(file, JSON.stringify(json));
  return file;
}

/** A valid bundle of two artifacts: its bytes, entries, and the fresh cache + target it is opened into. */
function fixture(): { bytes: Buffer; entries: ZipEntry[]; hashes: string[]; doc: string } {
  const store = createFeArtifactStore(path.join(root, 'src-cache'), { LLULL_FEA_MEMORY_MB: '0' });
  const hashes = [store.put(table(2)), store.put(table(4))].sort();
  const doc = documentFile(hashes);
  const out = path.join(root, 'ok.llullz');
  writeResultsBundle({ document: doc, out, store });
  const bytes = readFileSync(out);
  return { bytes, entries: unzip(bytes, { maxRatio: 1 }), hashes, doc };
}

let attempt = 0;
/** Opens `archive` bytes into a fresh cache; returns the code (`ok` on success) and asserts a refusal wrote nothing. */
function open(bytes: Uint8Array, maxBytes?: number): string {
  const file = path.join(root, `a${attempt++}.llullz`);
  const cache = path.join(root, `cache-${attempt}`);
  const target = path.join(root, `t${attempt}.llull`);
  writeFileSync(file, bytes);
  const result = openResultsBundle({
    archive: file,
    documentOut: target,
    store: createFeArtifactStore(cache, { LLULL_FEA_MEMORY_MB: '0' }),
    ...(maxBytes !== undefined ? { maxBytes } : {}),
  });
  if (!result.ok) {
    expect(existsSync(target)).toBe(false);
    expect(existsSync(cache) ? readdirSync(cache) : []).toEqual([]);
  }
  return result.ok ? 'ok' : result.code;
}

const manifestOf = (entries: ZipEntry[]): Record<string, unknown> =>
  JSON.parse(Buffer.from(entries.find((e) => e.name === 'llullz.json')?.data ?? new Uint8Array()).toString('utf8'));
const withManifest = (entries: ZipEntry[], manifest: unknown): ZipEntry[] =>
  entries.map((e) => (e.name === 'llullz.json' ? { name: e.name, data: Buffer.from(canonicalJson(manifest)) } : e));

describe('.llullz hostile archives', () => {
  it('survives bit flips and truncation: refused (or harmlessly identical), never thrown', () => {
    const { bytes } = fixture();
    expect(open(bytes)).toBe('ok');
    for (let at = 0; at < bytes.length; at += Math.ceil(bytes.length / 120)) {
      const flipped = Buffer.from(bytes);
      flipped[at] = (flipped[at] ?? 0) ^ 0x55;
      const code = open(flipped);
      expect(code === 'ok' || code.startsWith('LLZ_')).toBe(true);
    }
    for (const length of [0, 10, 21, Math.floor(bytes.length / 2), bytes.length - 1])
      expect(open(bytes.subarray(0, length))).toMatch(/^LLZ_/);
  });

  it('refuses hostile entry names, duplicates and upper-case hashes', () => {
    const { entries, hashes } = fixture();
    const first = entries.find((e) => e.name === `artifacts/${hashes[0]}.json.gz`) as ZipEntry;
    const rename = (name: string): ZipEntry[] => [...entries.filter((e) => e !== first), { name, data: first.data }];
    for (const name of ['artifacts/../x', `artifacts\\${hashes[0]}.json.gz`, '/x', `artifacts/${(hashes[0] ?? '').toUpperCase()}.json.gz`])
      expect(open(zipStore(rename(name)))).toBe('LLZ_INVALID');
    expect(open(zipStore([...entries, first]))).toBe('LLZ_INVALID');
  });

  it('refuses forged manifests: duplicate hash, kind mismatch, wrong sizes, unreferenced artifact', () => {
    const { entries, hashes } = fixture();
    const manifest = manifestOf(entries) as { artifacts: Record<string, unknown>[]; document: Record<string, unknown> };
    const [a] = manifest.artifacts;
    expect(open(zipStore(withManifest(entries, { ...manifest, artifacts: [...manifest.artifacts, a] })))).toBe('LLZ_INVALID');
    const kinds = manifest.artifacts.map((x) => ({ ...x, kind: 'fe_mesh' }));
    expect(open(zipStore(withManifest(entries, { ...manifest, artifacts: kinds })))).toBe('LLZ_INVALID');
    expect(open(zipStore(withManifest(entries, { ...manifest, document: { ...manifest.document, bytes: 1 } })))).toBe('LLZ_CHECKSUM');
    const stranger = createFeArtifactStore(path.join(root, 'other'), { LLULL_FEA_MEMORY_MB: '0' });
    const extra = stranger.put(table(9));
    const gz = gzipSync(canonicalJson(table(9)));
    const listed = [...manifest.artifacts, { hash: extra, kind: 'fe_table', bytes: gz.length, sha256: sha256Hex(gz) }];
    expect(
      open(zipStore([...withManifest(entries, { ...manifest, artifacts: listed }), { name: `artifacts/${extra}.json.gz`, data: gz }])),
    ).toBe('LLZ_INVALID');
    expect(hashes).toHaveLength(2);
  });

  it('refuses a forged artifact of a valid hash but unknown kind, leaving the cache empty', () => {
    const { entries, hashes } = fixture();
    const forged = { kind: 'evil', payload: 1 };
    const hash = sha256Hex(canonicalJson(forged));
    const gz = gzipSync(canonicalJson(forged));
    const doc = documentFile([hash]);
    const manifest = manifestOf(entries) as Record<string, unknown>;
    const documentBytes = readFileSync(doc);
    const forgedManifest = {
      ...manifest,
      document: { name: 'document.llull', bytes: documentBytes.length, sha256: sha256Hex(documentBytes) },
      artifacts: [{ hash, kind: 'evil', bytes: gz.length, sha256: sha256Hex(gz) }],
    };
    expect(
      open(
        zipStore([
          { name: 'llullz.json', data: Buffer.from(canonicalJson(forgedManifest)) },
          { name: 'document.llull', data: documentBytes },
          { name: `artifacts/${hash}.json.gz`, data: gz },
        ]),
      ),
    ).toBe('LLZ_INVALID');
    expect(hashes).toHaveLength(2);
  });

  it('stops inflating a 64 MiB bomb at the default byte cap (ratio, not size, refuses it)', () => {
    const { entries } = fixture();
    const bomb = { kind: 'fe_table', rows: [], pad: 'a'.repeat(64 * 1024 * 1024) };
    const hash = sha256Hex(canonicalJson(bomb));
    const gz = gzipSync(canonicalJson(bomb));
    const doc = documentFile([hash]);
    const documentBytes = readFileSync(doc);
    const manifest = {
      ...manifestOf(entries),
      document: { name: 'document.llull', bytes: documentBytes.length, sha256: sha256Hex(documentBytes) },
      artifacts: [{ hash, kind: 'fe_table', bytes: gz.length, sha256: sha256Hex(gz) }],
    };
    expect(
      open(
        zipStore([
          { name: 'llullz.json', data: Buffer.from(canonicalJson(manifest)) },
          { name: 'document.llull', data: documentBytes },
          { name: `artifacts/${hash}.json.gz`, data: gz },
        ]),
      ),
    ).toBe('LLZ_EXPANSION');
  });
});

describe('.llullz aliases', () => {
  it('does not bundle an input-hash alias (recomputed on the receiving machine)', () => {
    const store = createFeArtifactStore(path.join(root, 'a-cache'), { LLULL_FEA_MEMORY_MB: '0' });
    const content = store.put(table(3));
    const key = 'b'.repeat(64);
    store.alias(key, content);
    const out = path.join(root, 'alias.llullz');
    expect(writeResultsBundle({ document: documentFile([key]), out, store })).toMatchObject({ ok: true, artifacts: [], missing: [key] });
  });

  it('refuses a manifest that carries an alias for a referenced key: no poisoned cache entry', () => {
    const { entries, hashes } = fixture();
    const key = 'c'.repeat(64);
    const doc = documentFile([...hashes, key]);
    const documentBytes = readFileSync(doc);
    const manifest = {
      ...manifestOf(entries),
      document: { name: 'document.llull', bytes: documentBytes.length, sha256: sha256Hex(documentBytes) },
      aliases: [{ key, hash: hashes[0] }],
    };
    const forged = withManifest(entries, manifest).map((e) => (e.name === 'document.llull' ? { ...e, data: documentBytes } : e));
    expect(open(zipStore(forged))).toBe('LLZ_INVALID');
  });
});
