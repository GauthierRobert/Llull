/**
 * `.llullz`: a document with its FE / CFD result artifacts as one archive ("Save with results", FEA spec §6 persistence row, TR-FEA-05).
 * The `.llull` keeps summaries and content hashes; the artifacts live in the content-addressed cache (`artifactStore.ts`). The bundle carries
 * both so the results survive a move to another machine. Layout: `llullz.json` (canonical manifest: format, version, document sha256 / size,
 * artifacts with their hash, entry size and entry sha256, hashes the cache did not have), `document.llull` (the file as saved, byte for byte),
 * `artifacts/<hash>.json.gz` (gzip of the canonical artifact text; the name IS the content hash). Entries are STORED zip entries in a fixed
 * order with fixed timestamps (`zipStore`), so the same document and artifacts give the same bytes.
 * Opening is hostile-input safe: structural zip check, entry-count / total-size / expansion-ratio caps, a closed set of entry names, every entry
 * checked against the manifest, and every artifact re-hashed (canonical text sha256 must equal its name) before the first file is written.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { deserializeDocument } from '@core/commands/persistence/serialization';
import { getGeometryKernel } from '@core/geometry/kernel';
import { canonicalJson } from '@lib/canonicalJson';
import { isRecord } from '@lib/isRecord';
import { zipStore, type ZipEntry } from '@lib/zip';
import { unzip } from '@lib/zipRead';
import { packZipProblem } from '../scan/scanPackZip';
import { renameWithRetry } from '../writeFileAtomic';
import { sha256Hex } from '../sha256';
import type { FeArtifactStore } from './artifactStore';

const LLULLZ_VERSION = 1;
const DOCUMENT_ENTRY = 'document.llull';
const MANIFEST_ENTRY = 'llullz.json';
const ARTIFACT_PATH = /^artifacts\/([0-9a-f]{64})\.json\.gz$/;
const HASH = /^[0-9a-f]{64}$/;
/** Document keys whose value is the content hash of a cache artifact (mesh, results, topology field, explicit result). */
const ARTIFACT_KEYS: ReadonlySet<string> = new Set(['meshHash', 'resultsHash', 'fieldHash', 'artifactHash']);

/** Caps of one bundle. The zip is built and read in memory without ZIP64. */
const DEFAULT_MAX_BYTES = 1 << 30;
const DEFAULT_MAX_ENTRIES = 4096;
/** Largest decompressed / archived ratio of the whole artifact set; canonical JSON of a mesh deflates ~10x, so this is a wide margin. */
const MAX_EXPANSION_RATIO = 100;
const RATIO_SLACK_BYTES = 1 << 20;
const GZIP_LEVEL = 6;

type BundleFailureCode =
  | 'LLZ_DOCUMENT_UNREADABLE'
  | 'LLZ_TOO_LARGE'
  | 'LLZ_TOO_MANY_ENTRIES'
  | 'LLZ_EXPANSION'
  | 'LLZ_INVALID'
  | 'LLZ_CHECKSUM'
  | 'LLZ_EXISTS';

type BundleFailure = { readonly ok: false; readonly code: BundleFailureCode; readonly message: string };
const fail = (code: BundleFailureCode, message: string): BundleFailure => ({ ok: false, code, message });

interface BundledArtifact {
  readonly hash: string;
  readonly kind: string;
  /** Bytes and sha256 of the archive entry (the gzip). */
  readonly bytes: number;
  readonly sha256: string;
}

export interface BundleOptions {
  readonly document: string;
  readonly out: string;
  readonly store: FeArtifactStore;
  readonly maxBytes?: number;
  readonly maxEntries?: number;
}

export type BundleResult =
  | {
      readonly ok: true;
      readonly out: string;
      readonly bytes: number;
      readonly artifacts: readonly string[];
      /** Referenced by the document but absent from (or unreadable in) this machine's cache: not bundled. */
      readonly missing: readonly string[];
      readonly documentSha256: string;
    }
  | BundleFailure;

/** Sorted unique artifact hashes the document names (`meshHash`, `resultsHash`, ... and `fieldRefs[].resultsHash`). */
export function referencedArtifactHashes(documentJson: unknown): string[] {
  const found = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
    } else if (isRecord(value)) {
      for (const [key, inner] of Object.entries(value)) {
        if (ARTIFACT_KEYS.has(key) && typeof inner === 'string' && HASH.test(inner)) found.add(inner);
        else visit(inner);
      }
    }
  };
  visit(documentJson);
  return [...found].sort();
}

function parsedDocument(text: string): unknown {
  deserializeDocument(text, { kernel: getGeometryKernel() });
  return JSON.parse(text);
}

/**
 * Writes `out`: the document file and every referenced artifact the cache holds (re-verified: canonical text hashes to its name).
 * @failure unreadable / not a document -> LLZ_DOCUMENT_UNREADABLE; document, entry count or archive over the caps -> LLZ_TOO_LARGE / LLZ_TOO_MANY_ENTRIES.
 *   Nothing is written on failure. Artifacts the cache lacks do not fail the save: they are listed in `missing` (the results then read as missing there too).
 */
export function writeResultsBundle(options: BundleOptions): BundleResult {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  let documentBytes: Buffer;
  let documentJson: unknown;
  try {
    if (statSync(options.document).size > maxBytes)
      return fail('LLZ_TOO_LARGE', `${options.document} is larger than --max-bytes ${maxBytes}`);
    documentBytes = readFileSync(options.document);
    documentJson = parsedDocument(documentBytes.toString('utf8'));
  } catch {
    return fail('LLZ_DOCUMENT_UNREADABLE', `${options.document} is not a readable llull document`);
  }
  const hashes = referencedArtifactHashes(documentJson);
  if (hashes.length + 2 > maxEntries)
    return fail('LLZ_TOO_MANY_ENTRIES', `the document references ${hashes.length} artifacts; --max-entries is ${maxEntries}`);
  const entries: ZipEntry[] = [{ name: DOCUMENT_ENTRY, data: documentBytes }];
  const artifacts: BundledArtifact[] = [];
  const missing: string[] = [];
  let total = documentBytes.length;
  for (const hash of hashes) {
    const artifact = options.store.getAny(hash);
    if (artifact === null) {
      missing.push(hash);
      continue;
    }
    const gz = gzipSync(canonicalJson(artifact), { level: GZIP_LEVEL });
    total += gz.length;
    if (total > maxBytes) return fail('LLZ_TOO_LARGE', `the bundle would exceed ${maxBytes} bytes; raise --max-bytes`);
    entries.push({ name: `artifacts/${hash}.json.gz`, data: gz });
    artifacts.push({ hash, kind: artifact.kind, bytes: gz.length, sha256: sha256Hex(gz) });
  }
  const documentSha256 = sha256Hex(documentBytes);
  const manifest = canonicalJson({
    format: 'llullz',
    version: LLULLZ_VERSION,
    document: { name: DOCUMENT_ENTRY, bytes: documentBytes.length, sha256: documentSha256 },
    artifacts,
    missing,
  });
  entries.unshift({ name: MANIFEST_ENTRY, data: Buffer.from(manifest) });
  const archive = zipStore(entries);
  mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
  const temporary = `${options.out}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, archive);
    renameWithRetry(temporary, options.out);
  } finally {
    rmSync(temporary, { force: true });
  }
  return { ok: true, out: options.out, bytes: archive.length, artifacts: artifacts.map((a) => a.hash), missing, documentSha256 };
}

export interface OpenBundleOptions {
  readonly archive: string;
  /** Where the document file is written. */
  readonly documentOut: string;
  readonly store: FeArtifactStore;
  readonly maxBytes?: number;
  readonly maxEntries?: number;
  readonly overwrite?: boolean;
}

export type OpenBundleResult =
  | {
      readonly ok: true;
      readonly documentOut: string;
      readonly restored: readonly string[];
      readonly alreadyPresent: readonly string[];
      readonly missing: readonly string[];
    }
  | BundleFailure;

interface Manifest {
  readonly documentSha256: string;
  readonly artifacts: readonly BundledArtifact[];
  readonly missing: readonly string[];
}

function readManifest(data: Uint8Array): Manifest | string {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(data).toString('utf8'));
  } catch {
    return 'llullz.json is not JSON';
  }
  if (!isRecord(value) || value['format'] !== 'llullz' || value['version'] !== LLULLZ_VERSION)
    return `llullz.json is not llullz version ${LLULLZ_VERSION}`;
  const document = value['document'];
  if (!isRecord(document) || typeof document['sha256'] !== 'string' || !HASH.test(document['sha256']))
    return 'llullz.json has no document hash';
  const list = value['artifacts'];
  const missing = value['missing'];
  if (!Array.isArray(list) || !Array.isArray(missing) || !missing.every((h) => typeof h === 'string' && HASH.test(h)))
    return 'llullz.json has no artifact list';
  const artifacts: BundledArtifact[] = [];
  for (const item of list) {
    if (
      !isRecord(item) ||
      typeof item['hash'] !== 'string' ||
      !HASH.test(item['hash']) ||
      typeof item['sha256'] !== 'string' ||
      !HASH.test(item['sha256']) ||
      typeof item['bytes'] !== 'number' ||
      typeof item['kind'] !== 'string'
    )
      return 'llullz.json holds a malformed artifact entry';
    artifacts.push({ hash: item['hash'], kind: item['kind'], bytes: item['bytes'], sha256: item['sha256'] });
  }
  return { documentSha256: document['sha256'], artifacts, missing: missing as string[] };
}

/** The entry count the end-of-central-directory record declares, or null when there is none (the structural check names that). */
function declaredEntryCount(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let end = bytes.length - 22; end >= 0; end--) if (view.getUint32(end, true) === 0x06054b50) return view.getUint16(end + 10, true);
  return null;
}

/** The artifact of one gzip entry if its canonical text hashes to `hash`, else a reason. Output is capped at `limit` bytes. */
function verifiedArtifact(gz: Uint8Array, hash: string, limit: number): { readonly text: string } | string {
  let text: Buffer;
  try {
    text = gunzipSync(gz, { maxOutputLength: Math.max(limit, 1) });
  } catch (error) {
    return error instanceof RangeError || (error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE')
      ? 'expands past the size cap'
      : 'is not gzip data';
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.toString('utf8'));
  } catch {
    return 'is not JSON';
  }
  return sha256Hex(canonicalJson(parsed)) === hash ? { text: text.toString('utf8') } : 'does not hash to its name (tampered or damaged)';
}

/** Reads the archive's entries after the structural, count and size caps. */
function readEntries(options: OpenBundleOptions): ZipEntry[] | BundleFailure {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  try {
    if (statSync(options.archive).size > maxBytes)
      return fail('LLZ_TOO_LARGE', `${options.archive} is larger than --max-bytes ${maxBytes}`);
    const bytes = readFileSync(options.archive);
    const count = declaredEntryCount(bytes);
    if (count !== null && count > maxEntries)
      return fail('LLZ_TOO_MANY_ENTRIES', `${options.archive} declares ${count} entries; --max-entries is ${maxEntries}`);
    const problem = packZipProblem(bytes);
    if (problem !== null) return fail('LLZ_INVALID', `${options.archive}: ${problem}`);
    return unzip(bytes, { maxBytes, maxRatio: 1 });
  } catch (error) {
    return fail('LLZ_INVALID', `${options.archive}: ${error instanceof Error ? error.message : 'unreadable archive'}`);
  }
}

/**
 * Restores a bundle: verifies every entry, puts the artifacts into the cache, writes the document file byte for byte.
 * @failure not a zip / unexpected entry / bad manifest / entry the manifest lacks -> LLZ_INVALID; an entry or the document whose sha256 differs from the
 *   manifest, or an artifact whose canonical text does not hash to its name -> LLZ_CHECKSUM (the artifact is named); over the caps -> LLZ_TOO_LARGE /
 *   LLZ_TOO_MANY_ENTRIES / LLZ_EXPANSION; `documentOut` exists -> LLZ_EXISTS. The cache and the target are untouched on failure (all verified before the first write).
 */
export function openResultsBundle(options: OpenBundleOptions): OpenBundleResult {
  const entries = readEntries(options);
  if (!Array.isArray(entries)) return entries;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const byName = new Map(entries.map((entry) => [entry.name, entry.data]));
  const unexpected = entries.find((e) => e.name !== DOCUMENT_ENTRY && e.name !== MANIFEST_ENTRY && !ARTIFACT_PATH.test(e.name));
  if (unexpected !== undefined) return fail('LLZ_INVALID', `the archive holds the unexpected entry ${unexpected.name.slice(0, 80)}`);
  const manifestBytes = byName.get(MANIFEST_ENTRY);
  const documentBytes = byName.get(DOCUMENT_ENTRY);
  if (manifestBytes === undefined || documentBytes === undefined)
    return fail('LLZ_INVALID', 'the archive has no llullz.json / document.llull');
  const manifest = readManifest(manifestBytes);
  if (typeof manifest === 'string') return fail('LLZ_INVALID', manifest);
  if (sha256Hex(documentBytes) !== manifest.documentSha256) return fail('LLZ_CHECKSUM', 'document.llull does not match its sha256');
  try {
    deserializeDocument(Buffer.from(documentBytes).toString('utf8'), { kernel: getGeometryKernel() });
  } catch {
    return fail('LLZ_INVALID', 'document.llull is not a llull document');
  }
  const listed = new Set(manifest.artifacts.map((a) => `artifacts/${a.hash}.json.gz`));
  const stray = entries.find((e) => ARTIFACT_PATH.test(e.name) && !listed.has(e.name));
  if (stray !== undefined) return fail('LLZ_INVALID', `${stray.name} is not listed in llullz.json`);
  if (existsSync(options.documentOut) && options.overwrite !== true)
    return fail('LLZ_EXISTS', `${options.documentOut} exists; pass --force to replace it`);
  const verified: { readonly hash: string; readonly text: string }[] = [];
  let expanded = 0;
  let archived = 0;
  for (const artifact of manifest.artifacts) {
    const name = `artifacts/${artifact.hash}.json.gz`;
    const gz = byName.get(name);
    if (gz === undefined) return fail('LLZ_INVALID', `the archive lacks ${name}`);
    if (gz.length !== artifact.bytes || sha256Hex(gz) !== artifact.sha256)
      return fail('LLZ_CHECKSUM', `${name} does not match its sha256 (tampered or damaged)`);
    const result = verifiedArtifact(gz, artifact.hash, maxBytes - expanded);
    if (typeof result === 'string') return fail(result.startsWith('expands') ? 'LLZ_EXPANSION' : 'LLZ_CHECKSUM', `${name} ${result}`);
    expanded += Buffer.byteLength(result.text);
    archived += gz.length;
    if (expanded > Math.min(maxBytes, archived * MAX_EXPANSION_RATIO + RATIO_SLACK_BYTES))
      return fail(
        'LLZ_EXPANSION',
        `${name}: the artifacts expand more than ${MAX_EXPANSION_RATIO}x (or past ${maxBytes} bytes): refused as a zip bomb`,
      );
    verified.push({ hash: artifact.hash, text: result.text });
  }
  const restored: string[] = [];
  const alreadyPresent: string[] = [];
  for (const { hash, text } of verified) {
    if (options.store.getAny(hash) !== null) {
      alreadyPresent.push(hash);
      continue;
    }
    const stored = options.store.put(JSON.parse(text) as Parameters<FeArtifactStore['put']>[0]);
    if (stored !== hash) return fail('LLZ_CHECKSUM', `artifacts/${hash}.json.gz stored under ${stored}: refused`);
    restored.push(hash);
  }
  mkdirSync(path.dirname(path.resolve(options.documentOut)), { recursive: true });
  writeFileSync(options.documentOut, documentBytes);
  return { ok: true, documentOut: options.documentOut, restored, alreadyPresent, missing: manifest.missing };
}
