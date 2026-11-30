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
import { renameWithRetry, writeFileKeepingBackup } from '../writeFileAtomic';
import { sha256Hex } from '../sha256';
import { type FeArtifactCache, type FeArtifactStore, isArtifact } from './artifactStore';

const LLULLZ_VERSION = 1;
const DOCUMENT_ENTRY = 'document.llull';
const MANIFEST_ENTRY = 'llullz.json';
const ARTIFACT_PATH = /^artifacts\/([0-9a-f]{64})\.json\.gz$/;
const HASH = /^[0-9a-f]{64}$/;
/**
 * Document keys whose value is the content hash of a cache artifact (mesh, results, topology field, explicit result).
 * The walk is by key name over the whole document (no typed paths): a lookalike key only adds a hash the cache lacks, listed in `missing`. */
const ARTIFACT_KEYS: ReadonlySet<string> = new Set(['meshHash', 'resultsHash', 'fieldHash', 'artifactHash', 'sourceResultsHash']);

/** Caps of one bundle. The zip is built and read in memory without ZIP64. */
const DEFAULT_MAX_BYTES = 1 << 30;
const DEFAULT_MAX_ENTRIES = 4096;
/** Largest decompressed / archived ratio of the whole artifact set; canonical JSON of a mesh deflates ~10x, so this is a wide margin. */
const MAX_EXPANSION_RATIO = 100;
const RATIO_SLACK_BYTES = 1 << 20;
const GZIP_LEVEL = 6;
const GZIP_OS_UNIX = 3;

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

/** gzip with the header OS byte fixed (Node writes the platform's), so the entry does not depend on the OS; the deflate stream is the zlib build's. */
function gzipDeterministic(text: string): Buffer {
  const gz = gzipSync(text, { level: GZIP_LEVEL });
  gz[9] = GZIP_OS_UNIX;
  return gz;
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
  const aliases: { key: string; hash: string }[] = [];
  const bundled = new Set<string>();
  for (const reference of hashes) {
    const artifact = options.store.getAny(reference);
    if (artifact === null) {
      missing.push(reference);
      continue;
    }
    const text = canonicalJson(artifact);
    const hash = sha256Hex(text);
    const aliased = hash !== reference && existsSync(path.join(options.store.directory, `${reference}.ref`));
    if (hash !== reference && !aliased) {
      missing.push(reference);
      continue;
    }
    if (aliased) aliases.push({ key: reference, hash });
    if (bundled.has(hash)) continue;
    bundled.add(hash);
    const gz = gzipDeterministic(text);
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
    aliases,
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
  readonly store: FeArtifactCache;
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
  readonly documentBytes: number;
  readonly artifacts: readonly BundledArtifact[];
  readonly aliases: readonly { readonly key: string; readonly hash: string }[];
  readonly missing: readonly string[];
}

const isHash = (value: unknown): value is string => typeof value === 'string' && HASH.test(value);

function readArtifactEntries(list: readonly unknown[]): BundledArtifact[] | string {
  const artifacts: BundledArtifact[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (
      !isRecord(item) ||
      !isHash(item['hash']) ||
      !isHash(item['sha256']) ||
      typeof item['bytes'] !== 'number' ||
      typeof item['kind'] !== 'string'
    )
      return 'llullz.json holds a malformed artifact entry';
    if (seen.has(item['hash'])) return `llullz.json lists the artifact ${item['hash']} twice`;
    seen.add(item['hash']);
    artifacts.push({ hash: item['hash'], kind: item['kind'], bytes: item['bytes'], sha256: item['sha256'] });
  }
  return artifacts;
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
  if (!isRecord(document) || !isHash(document['sha256']) || !Number.isInteger(document['bytes']))
    return 'llullz.json has no document hash / size';
  const { artifacts: list, aliases, missing } = value;
  if (!Array.isArray(list) || !Array.isArray(aliases) || !Array.isArray(missing) || !missing.every(isHash))
    return 'llullz.json has no artifact list';
  const artifacts = readArtifactEntries(list);
  if (typeof artifacts === 'string') return artifacts;
  const names = new Set(artifacts.map((a) => a.hash));
  const keys = new Set<string>();
  const pairs: { key: string; hash: string }[] = [];
  for (const alias of aliases) {
    if (!isRecord(alias) || !isHash(alias['key']) || !isHash(alias['hash']) || !names.has(alias['hash']) || keys.has(alias['key']))
      return 'llullz.json holds a malformed alias entry';
    keys.add(alias['key']);
    pairs.push({ key: alias['key'], hash: alias['hash'] });
  }
  return { documentSha256: document['sha256'], documentBytes: Number(document['bytes']), artifacts, aliases: pairs, missing };
}

/** The entry count the end-of-central-directory record declares, or null when there is none (the structural check names that). */
function declaredEntryCount(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let end = bytes.length - 22; end >= 0; end--) if (view.getUint32(end, true) === 0x06054b50) return view.getUint16(end + 10, true);
  return null;
}

/** The artifact of one gzip entry if its canonical text hashes to `hash`, else a reason. Inflating stops at `limit` bytes. */
function verifiedArtifact(gz: Uint8Array, hash: string, limit: number): { readonly text: string; readonly kind: string } | string {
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
  if (sha256Hex(canonicalJson(parsed)) !== hash) return 'does not hash to its name (tampered or damaged)';
  return isArtifact(parsed) ? { text: text.toString('utf8'), kind: parsed.kind } : 'is not a known artifact kind';
}

/** Reads the archive's entries after the structural, count and size caps. Peak memory is the archive plus its entries (about twice the file) and then one inflated artifact. */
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

interface VerifiedBundle {
  readonly manifest: Manifest;
  readonly documentBytes: Uint8Array;
  readonly verified: readonly { readonly hash: string; readonly text: string }[];
}

/** Every check of an opened archive, with no write: names, manifest, document, references, entry hashes, kinds and the expansion caps. */
function verifyBundle(entries: readonly ZipEntry[], maxBytes: number): VerifiedBundle | BundleFailure {
  const byName = new Map(entries.map((entry) => [entry.name, entry.data]));
  const unexpected = entries.find((e) => e.name !== DOCUMENT_ENTRY && e.name !== MANIFEST_ENTRY && !ARTIFACT_PATH.test(e.name));
  if (unexpected !== undefined) return fail('LLZ_INVALID', `the archive holds the unexpected entry ${unexpected.name.slice(0, 80)}`);
  const manifestBytes = byName.get(MANIFEST_ENTRY);
  const documentBytes = byName.get(DOCUMENT_ENTRY);
  if (manifestBytes === undefined || documentBytes === undefined)
    return fail('LLZ_INVALID', 'the archive has no llullz.json / document.llull');
  const manifest = readManifest(manifestBytes);
  if (typeof manifest === 'string') return fail('LLZ_INVALID', manifest);
  if (documentBytes.length !== manifest.documentBytes || sha256Hex(documentBytes) !== manifest.documentSha256)
    return fail('LLZ_CHECKSUM', 'document.llull does not match its sha256');
  let references: string[];
  try {
    const text = Buffer.from(documentBytes).toString('utf8');
    deserializeDocument(text, { kernel: getGeometryKernel() });
    references = referencedArtifactHashes(JSON.parse(text));
  } catch {
    return fail('LLZ_INVALID', 'document.llull is not a llull document');
  }
  const listed = new Set(manifest.artifacts.map((a) => `artifacts/${a.hash}.json.gz`));
  const stray = entries.find((e) => ARTIFACT_PATH.test(e.name) && !listed.has(e.name));
  if (stray !== undefined) return fail('LLZ_INVALID', `${stray.name} is not listed in llullz.json`);
  const referenced = new Set(references);
  const aliasTargets = new Set(manifest.aliases.map((a) => a.hash));
  const unreferenced = manifest.artifacts.find((a) => !referenced.has(a.hash) && !aliasTargets.has(a.hash));
  const strayAlias = manifest.aliases.find((a) => !referenced.has(a.key));
  if (unreferenced !== undefined || strayAlias !== undefined)
    return fail('LLZ_INVALID', `llullz.json names ${unreferenced?.hash ?? strayAlias?.key ?? ''}, which the document does not reference`);
  const verified: { hash: string; text: string }[] = [];
  let expanded = 0;
  let archived = 0;
  for (const artifact of manifest.artifacts) {
    const name = `artifacts/${artifact.hash}.json.gz`;
    const gz = byName.get(name);
    if (gz === undefined) return fail('LLZ_INVALID', `the archive lacks ${name}`);
    if (gz.length !== artifact.bytes || sha256Hex(gz) !== artifact.sha256)
      return fail('LLZ_CHECKSUM', `${name} does not match its sha256 (tampered or damaged)`);
    archived += gz.length;
    const limit = Math.min(maxBytes - expanded, archived * MAX_EXPANSION_RATIO + RATIO_SLACK_BYTES - expanded);
    const bomb = `${name} expands more than ${MAX_EXPANSION_RATIO}x (or past ${maxBytes} bytes): refused as a zip bomb`;
    if (limit <= 0) return fail('LLZ_EXPANSION', bomb);
    const result = verifiedArtifact(gz, artifact.hash, limit);
    if (typeof result === 'string') {
      if (result.startsWith('expands')) return fail('LLZ_EXPANSION', bomb);
      return fail(result.startsWith('is not a known') ? 'LLZ_INVALID' : 'LLZ_CHECKSUM', `${name} ${result}`);
    }
    if (result.kind !== artifact.kind) return fail('LLZ_INVALID', `${name} is a ${result.kind}, the manifest says ${artifact.kind}`);
    expanded += Buffer.byteLength(result.text);
    verified.push({ hash: artifact.hash, text: result.text });
  }
  return { manifest, documentBytes, verified };
}

/**
 * Restores a bundle: verifies every entry, puts the artifacts into the cache, writes the document file (atomically; `--force` keeps a `.bak`).
 * @failure not a zip / unexpected entry / bad manifest / entry the manifest lacks / artifact of an unknown kind, of another kind than the manifest says or
 *   that the document does not reference -> LLZ_INVALID; an entry or the document whose sha256 differs from the manifest, or an artifact whose canonical text
 *   does not hash to its name -> LLZ_CHECKSUM (the artifact is named); over the caps -> LLZ_TOO_LARGE / LLZ_TOO_MANY_ENTRIES / LLZ_EXPANSION (inflating stops at
 *   the cap); `documentOut` exists -> LLZ_EXISTS. The cache and the target are untouched on failure of a check (all verified before the first write).
 */
export function openResultsBundle(options: OpenBundleOptions): OpenBundleResult {
  const entries = readEntries(options);
  if (!Array.isArray(entries)) return entries;
  if (existsSync(options.documentOut) && options.overwrite !== true)
    return fail('LLZ_EXISTS', `${options.documentOut} exists; pass --force to replace it`);
  const checked = verifyBundle(entries, options.maxBytes ?? DEFAULT_MAX_BYTES);
  if ('ok' in checked) return checked;
  const restored: string[] = [];
  const alreadyPresent: string[] = [];
  try {
    for (const { hash, text } of checked.verified) {
      if (options.store.getAny(hash) !== null) {
        alreadyPresent.push(hash);
        continue;
      }
      const stored = options.store.put(JSON.parse(text) as Parameters<FeArtifactStore['put']>[0]);
      if (stored !== hash) return fail('LLZ_CHECKSUM', `artifacts/${hash}.json.gz stored under ${stored}: refused`);
      restored.push(hash);
    }
    for (const { key, hash } of checked.manifest.aliases) if (options.store.getAny(key) === null) options.store.alias(key, hash);
    mkdirSync(path.dirname(path.resolve(options.documentOut)), { recursive: true });
    writeFileKeepingBackup(options.documentOut, Buffer.from(checked.documentBytes).toString('utf8'));
  } catch (error) {
    return fail(
      'LLZ_INVALID',
      `writing the cache or ${options.documentOut} failed: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
  }
  return { ok: true, documentOut: options.documentOut, restored, alreadyPresent, missing: checked.manifest.missing };
}
