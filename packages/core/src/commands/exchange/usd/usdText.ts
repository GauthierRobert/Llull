/** Text helpers of the usda writer: numbers, strings, tuples, prim names, indentation. Deterministic: no locale, no clock. */

/** A finite number as usda text (shortest round-trip digits; -0 and non-finite values become 0). */
export function usdNumber(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '0';
  return String(value);
}

/** `(a, b, c)`. */
export const usdTuple = (values: readonly number[]): string => `(${values.map(usdNumber).join(', ')})`;

/** `[(a, b, c), ...]` over `values` flattened `size` numbers at a time. */
export function usdTupleArray(values: ArrayLike<number>, size: number): string {
  const rows: string[] = [];
  for (let i = 0; i + size <= values.length; i += size) {
    const row: string[] = [];
    for (let c = 0; c < size; c++) row.push(usdNumber(values[i + c] ?? 0));
    rows.push(`(${row.join(', ')})`);
  }
  return `[${rows.join(', ')}]`;
}

/** `[a, b, c]`. */
export function usdArray(values: ArrayLike<number>): string {
  const out: string[] = [];
  for (let i = 0; i < values.length; i++) out.push(usdNumber(values[i] ?? 0));
  return `[${out.join(', ')}]`;
}

/** A usda string literal: quotes, backslashes and control characters escaped. */
export function usdString(value: string): string {
  let out = '"';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f) out += `\\x${code.toString(16).padStart(2, '0')}`;
    else out += ch;
  }
  return `${out}"`;
}

/** An asset path literal `@path@`; `@`, newlines and control characters (which would end it) become `_`. */
export const usdAsset = (path: string): string => `@${path.replace(/[@\p{Cc}]/gu, '_')}@`;

/** A valid prim name: `[A-Za-z_][A-Za-z0-9_]*` made from `raw` (other characters -> `_`, a leading digit gets a `_` prefix, empty -> `unnamed`). */
export function sanitizeName(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_]/g, '_');
  if (cleaned === '') return 'unnamed';
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
}

/** Unique prim names among the children of one parent: the second `a` becomes `a_2`. */
export class NameScope {
  private readonly used = new Set<string>();

  take(raw: string): string {
    const base = sanitizeName(raw);
    let name = base;
    for (let n = 2; this.used.has(name); n++) name = `${base}_${n}`;
    this.used.add(name);
    return name;
  }
}

/** `lines` indented by `depth` levels of 4 spaces. */
export function indentLines(lines: readonly string[], depth: number): string[] {
  const pad = '    '.repeat(depth);
  return lines.map((line) => (line === '' ? line : pad + line));
}

/** `def <type> "<name>" (<meta lines>) { <body> }` as lines (no metadata block when `meta` is empty). */
export function primBlock(typeName: string, name: string, meta: readonly string[], body: readonly string[]): string[] {
  const head = `def ${typeName === '' ? '' : `${typeName} `}"${name}"`;
  return [head, ...(meta.length > 0 ? ['(', ...indentLines(meta, 1), ')'] : []), '{', ...indentLines(body, 1), '}'];
}
