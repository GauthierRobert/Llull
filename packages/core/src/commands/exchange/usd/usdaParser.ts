/**
 * Parser of the usda text subset import_usd reads: the layer metadata and `def` / `over` / `class` prims with typeName, metadata, attributes
 * (typed values: numbers, strings, asset paths, tuples, arrays, dictionaries; connections; timeSamples), relationships, and nested prims.
 * Variant sets are skipped (warned). Bounded by `limits`: prim count, nesting depth, value nesting.
 */

import { Lexer, type Token, UsdError } from './usdaLexer';

export interface UsdAsset {
  readonly asset: string;
}
export interface UsdPath {
  readonly path: string;
}
/** A reference / payload target: an asset (external file) and / or a prim path. */
export interface UsdTarget {
  readonly asset?: string;
  readonly path?: string;
}
export type UsdValue =
  | number
  | string
  | boolean
  | null
  | UsdAsset
  | UsdPath
  | UsdTarget
  | readonly UsdValue[]
  | { readonly [key: string]: UsdValue };

export interface UsdAttribute {
  readonly typeName: string;
  readonly name: string;
  readonly value?: UsdValue;
  /** `inputs:x.connect = </path.outputs:y>` targets. */
  readonly connect: readonly string[];
  /** `.timeSamples` entries (the importer reads the first and warns). */
  readonly samples?: readonly (readonly [number, UsdValue])[];
  readonly metadata: Readonly<Record<string, UsdValue>>;
}

export interface UsdPrim {
  readonly specifier: 'def' | 'over' | 'class';
  readonly typeName: string;
  readonly name: string;
  readonly metadata: Readonly<Record<string, UsdValue>>;
  readonly attributes: Map<string, UsdAttribute>;
  readonly relationships: Map<string, readonly string[]>;
  readonly children: UsdPrim[];
}

export interface UsdLayer {
  readonly metadata: Readonly<Record<string, UsdValue>>;
  readonly roots: UsdPrim[];
  /** Constructs the importer skipped (variant sets ...). */
  readonly skipped: string[];
}

export interface ParseLimits {
  readonly maxPrims: number;
  readonly maxDepth: number;
}

const SPECIFIERS = new Set(['def', 'over', 'class']);
const LIST_OPS = new Set(['prepend', 'append', 'delete', 'add', 'reorder']);
const MAX_VALUE_DEPTH = 16;

class Parser {
  private readonly lex: Lexer;
  private prims = 0;
  readonly skipped: string[] = [];

  constructor(
    source: string,
    private readonly limits: ParseLimits,
  ) {
    this.lex = new Lexer(source);
  }

  private fail(message: string): never {
    throw new UsdError('USD_MALFORMED', `line ${this.lex.line}: ${message}`);
  }

  private punct(text: string): void {
    const token = this.lex.next();
    if (token.kind !== 'punct' || token.text !== text) this.fail(`expected '${text}'`);
  }

  private isPunct(text: string): boolean {
    const token = this.lex.peek();
    return token.kind === 'punct' && token.text === text;
  }

  private ident(): string {
    const token = this.lex.next();
    if (token.kind !== 'ident') this.fail('expected a name');
    return token.text;
  }

  /** One value: scalar, asset (with an optional following path = a reference target), path, tuple / array, dictionary. */
  private value(depth: number): UsdValue {
    if (depth > MAX_VALUE_DEPTH) this.fail('values nested too deeply');
    const token: Token = this.lex.next();
    switch (token.kind) {
      case 'number':
        return token.value;
      case 'string':
        return token.value;
      case 'path':
        return { path: token.value };
      case 'asset': {
        if (this.lex.peek().kind === 'path') {
          const path = this.lex.next();
          return { asset: token.value, path: path.kind === 'path' ? path.value : '' };
        }
        return { asset: token.value };
      }
      case 'ident':
        if (token.text === 'None') return null;
        if (token.text === 'true') return true;
        if (token.text === 'false') return false;
        if (token.text === 'inf') return Number.POSITIVE_INFINITY;
        if (token.text === 'nan') return Number.NaN;
        return token.text;
      case 'punct':
        if (token.text === '(' || token.text === '[') return this.sequence(token.text === '(' ? ')' : ']', depth + 1);
        if (token.text === '{') return this.dictionary(depth + 1);
        return this.fail(`unexpected '${token.text}' in a value`);
      case 'eof':
        return this.fail('unexpected end of file in a value');
    }
  }

  private sequence(close: string, depth: number): readonly UsdValue[] {
    const items: UsdValue[] = [];
    while (!this.isPunct(close)) {
      items.push(this.value(depth));
      if (this.isPunct(',')) this.lex.next();
      else if (!this.isPunct(close)) this.fail(`expected ',' or '${close}'`);
    }
    this.lex.next();
    return items;
  }

  /** `{ type name = value ... }` (or `name = value`): entries keyed by name. */
  private dictionary(depth: number): { readonly [key: string]: UsdValue } {
    const entries: { [key: string]: UsdValue } = Object.create(null) as { [key: string]: UsdValue };
    while (!this.isPunct('}')) {
      let name = this.lex.next();
      if (name.kind === 'ident' && this.lex.peek().kind !== 'punct') name = this.lex.next();
      const key =
        name.kind === 'string' || name.kind === 'ident'
          ? name.kind === 'string'
            ? name.value
            : name.text
          : this.fail('expected a dictionary key');
      this.punct('=');
      entries[key] = this.value(depth);
      if (this.isPunct(';') || this.isPunct(',')) this.lex.next();
    }
    this.lex.next();
    return entries;
  }

  private timeSamples(): (readonly [number, UsdValue])[] {
    this.punct('{');
    const samples: (readonly [number, UsdValue])[] = [];
    while (!this.isPunct('}')) {
      const time = this.lex.next();
      if (time.kind !== 'number') this.fail('expected a time code');
      this.punct(':');
      samples.push([time.value, this.value(0)]);
      if (this.isPunct(',')) this.lex.next();
    }
    this.lex.next();
    return samples;
  }

  /** `( ... )`: `[listop] key = value` entries and bare doc strings. */
  private metadata(): Record<string, UsdValue> {
    const meta: Record<string, UsdValue> = Object.create(null) as Record<string, UsdValue>;
    this.punct('(');
    while (!this.isPunct(')')) {
      let token = this.lex.next();
      if (token.kind === 'string') continue;
      if (token.kind === 'ident' && LIST_OPS.has(token.text)) token = this.lex.next();
      if (token.kind !== 'ident') this.fail('expected a metadata key');
      this.punct('=');
      meta[token.text] = this.value(0);
      if (this.isPunct(';')) this.lex.next();
    }
    this.lex.next();
    return meta;
  }

  private skipBraces(): void {
    this.punct('{');
    for (let depth = 1; depth > 0; ) {
      const token = this.lex.next();
      if (token.kind === 'eof') this.fail('unterminated block');
      if (token.kind === 'punct') depth += token.text === '{' ? 1 : token.text === '}' ? -1 : 0;
    }
  }

  private pathList(value: UsdValue): string[] {
    const items = Array.isArray(value) ? (value as readonly UsdValue[]) : [value];
    return items.flatMap((item) =>
      typeof item === 'object' && item !== null && 'path' in item && typeof item.path === 'string' ? [item.path] : [],
    );
  }

  /** An attribute or relationship statement; the leading modifiers are already read. */
  private property(prim: UsdPrim, first: string): void {
    let typeName = first;
    while (typeName === 'custom' || typeName === 'uniform' || typeName === 'varying' || LIST_OPS.has(typeName)) typeName = this.ident();
    if (typeName === 'rel') {
      const name = this.ident();
      let targets: string[] = [];
      if (this.isPunct('=')) {
        this.lex.next();
        targets = this.pathList(this.value(0));
      }
      if (this.isPunct('(')) this.metadata();
      prim.relationships.set(name, targets);
      return;
    }
    const full = this.ident();
    const suffix = full.endsWith('.connect') ? '.connect' : full.endsWith('.timeSamples') ? '.timeSamples' : '';
    const name = full.slice(0, full.length - suffix.length);
    const previous = prim.attributes.get(name);
    let value: UsdValue | undefined;
    let connect: string[] = [...(previous?.connect ?? [])];
    let samples = previous?.samples;
    if (this.isPunct('=')) {
      this.lex.next();
      if (suffix === '.timeSamples') samples = this.timeSamples();
      else if (suffix === '.connect') connect = this.pathList(this.value(0));
      else value = this.value(0);
    }
    const metadata = this.isPunct('(') ? this.metadata() : {};
    prim.attributes.set(name, {
      typeName: previous?.typeName ?? typeName,
      name,
      ...(value !== undefined ? { value } : previous?.value !== undefined ? { value: previous.value } : {}),
      connect,
      ...(samples !== undefined ? { samples } : {}),
      metadata: { ...previous?.metadata, ...metadata },
    });
  }

  private body(prim: UsdPrim, depth: number): void {
    this.punct('{');
    while (!this.isPunct('}')) {
      const token = this.lex.next();
      if (token.kind !== 'ident') this.fail('expected a prim or a property');
      if (SPECIFIERS.has(token.text)) prim.children.push(this.prim(token.text as UsdPrim['specifier'], depth + 1));
      else if (token.text === 'variantSet') {
        this.lex.next();
        this.punct('=');
        this.skipBraces();
        this.skipped.push(`variantSet in ${prim.name}`);
      } else this.property(prim, token.text);
      if (this.isPunct(';')) this.lex.next();
    }
    this.lex.next();
  }

  private prim(specifier: UsdPrim['specifier'], depth: number): UsdPrim {
    if (depth > this.limits.maxDepth) throw new UsdError('USD_LIMIT', `prims nested deeper than ${this.limits.maxDepth} levels`);
    if (++this.prims > this.limits.maxPrims) throw new UsdError('USD_LIMIT', `more than ${this.limits.maxPrims} prims`);
    let typeName = '';
    let token = this.lex.next();
    if (token.kind === 'ident') {
      typeName = token.text;
      token = this.lex.next();
    }
    if (token.kind !== 'string') this.fail('expected the prim name in quotes');
    const metadata = this.isPunct('(') ? this.metadata() : {};
    const prim: UsdPrim = {
      specifier,
      typeName,
      name: token.value,
      metadata,
      attributes: new Map(),
      relationships: new Map(),
      children: [],
    };
    this.body(prim, depth);
    return prim;
  }

  layer(): UsdLayer {
    const metadata = this.isPunct('(') ? this.metadata() : {};
    const roots: UsdPrim[] = [];
    for (;;) {
      const token = this.lex.next();
      if (token.kind === 'eof') break;
      if (token.kind !== 'ident' || !SPECIFIERS.has(token.text)) this.fail('expected def, over or class');
      roots.push(this.prim(token.text as UsdPrim['specifier'], 1));
    }
    return { metadata, roots, skipped: this.skipped };
  }
}

/** Parses a usda document (its `#usda 1.0` magic included). */
export function parseUsda(text: string, limits: ParseLimits): UsdLayer {
  if (!/^#usda\s+\d/.test(text.replace(/^﻿/, ''))) throw new UsdError('USD_MALFORMED', 'the text does not start with "#usda 1.0"');
  return new Parser(text, limits).layer();
}
