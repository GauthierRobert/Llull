/** The bytes import_usd is given: a usda text layer or a usdz package (uncompressed zip with a usda root layer first; its textures become readable files). */

import { unzip } from '../../../lib/zipRead';
import { MAX_IMPORT_BYTES } from '../../limits';
import { UsdError } from './usdaLexer';

export interface UsdSource {
  readonly text: string;
  /** Files of the package by normalized path (textures); empty for a plain layer. */
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly packaged: boolean;
}

const CRATE_MAGIC = 'PXR-USDC';
const decoder = new TextDecoder('utf-8');

const startsWith = (bytes: Uint8Array, magic: string): boolean => magic.split('').every((ch, i) => bytes[i] === ch.charCodeAt(0));

function refuseCrate(): never {
  throw new UsdError('USD_BINARY_UNSUPPORTED', 'the file is a binary USD crate (PXR-USDC), which is not read');
}

/** Normalized package path: no `./`, `..` collapsed, forward slashes, no leading slash. */
export function packagePath(path: string): string {
  const out: string[] = [];
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

/** Reads `bytes` (usda text, or a usdz zip) or `text`; a crate refuses USD_BINARY_UNSUPPORTED. */
export function readUsdSource(input: { readonly text: string } | { readonly bytes: Uint8Array }): UsdSource {
  if ('text' in input) return { text: input.text, files: new Map(), packaged: false };
  const { bytes } = input;
  if (startsWith(bytes, CRATE_MAGIC)) refuseCrate();
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    let entries;
    try {
      entries = unzip(bytes, { maxBytes: MAX_IMPORT_BYTES });
    } catch (error) {
      throw new UsdError('USD_MALFORMED', `the usdz package could not be read (${error instanceof Error ? error.message : String(error)})`);
    }
    const root = entries.find((entry) => /\.(usda|usd|usdc)$/i.test(entry.name));
    if (root === undefined) throw new UsdError('USD_MALFORMED', 'the usdz package holds no USD layer');
    if (/\.usdc$/i.test(root.name) || startsWith(root.data, CRATE_MAGIC)) refuseCrate();
    const files = new Map<string, Uint8Array>();
    for (const entry of entries) if (entry !== root) files.set(packagePath(entry.name), entry.data);
    return { text: decoder.decode(root.data), files, packaged: true };
  }
  return { text: decoder.decode(bytes), files: new Map(), packaged: false };
}
