/** Tokenizer of the usda text subset import_usd reads. Bounded: it only ever advances, every token is a slice of the input. */

export class UsdError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type Token =
  | { readonly kind: 'ident'; readonly text: string }
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'asset'; readonly value: string }
  | { readonly kind: 'path'; readonly value: string }
  | { readonly kind: 'punct'; readonly text: string }
  | { readonly kind: 'eof' };

const IDENT = /[A-Za-z_][A-Za-z0-9_:.]*(\[\])?/y;
const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|-inf(?![\w:.])/y;
const PUNCT = '()[]{}=,;:';
const ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', "'": "'", '0': '\0' };

export class Lexer {
  private at = 0;
  private peeked: Token | null = null;

  constructor(private readonly source: string) {}

  /** 1-based line of the cursor, for error messages. */
  get line(): number {
    let line = 1;
    for (let i = 0; i < this.at && i < this.source.length; i++) if (this.source.charCodeAt(i) === 10) line++;
    return line;
  }

  peek(): Token {
    this.peeked ??= this.scan();
    return this.peeked;
  }

  next(): Token {
    const token = this.peek();
    this.peeked = null;
    return token;
  }

  private skipSpace(): void {
    const s = this.source;
    while (this.at < s.length) {
      const c = s.charCodeAt(this.at);
      if (c === 35) while (this.at < s.length && s.charCodeAt(this.at) !== 10) this.at++;
      else if (c === 32 || c === 9 || c === 10 || c === 13 || c === 0xfeff) this.at++;
      else break;
    }
  }

  private fail(message: string): never {
    throw new UsdError('USD_MALFORMED', `line ${this.line}: ${message}`);
  }

  private quoted(): string {
    const s = this.source;
    const quote = s[this.at] ?? '"';
    const triple = s.startsWith(quote.repeat(3), this.at);
    this.at += triple ? 3 : 1;
    const parts: string[] = [];
    let from = this.at;
    for (;;) {
      if (this.at >= s.length) this.fail('unterminated string');
      const ch = s[this.at] ?? '';
      if (triple ? s.startsWith(quote.repeat(3), this.at) : ch === quote) {
        parts.push(s.slice(from, this.at));
        this.at += triple ? 3 : 1;
        return parts.join('');
      }
      if (!triple && ch === '\n') this.fail('newline in a string');
      if (ch === '\\') {
        parts.push(s.slice(from, this.at));
        const code = s[this.at + 1] ?? '';
        if (code === 'x') {
          parts.push(String.fromCharCode(Number.parseInt(s.slice(this.at + 2, this.at + 4), 16) || 0));
          this.at += 4;
        } else {
          parts.push(ESCAPES[code] ?? code);
          this.at += 2;
        }
        from = this.at;
      } else this.at++;
    }
  }

  private scan(): Token {
    this.skipSpace();
    const s = this.source;
    if (this.at >= s.length) return { kind: 'eof' };
    const ch = s[this.at] ?? '';
    if (ch === '"' || ch === "'") return { kind: 'string', value: this.quoted() };
    if (ch === '@') {
      const triple = s.startsWith('@@@', this.at);
      const close = triple ? '@@@' : '@';
      const start = this.at + close.length;
      const end = s.indexOf(close, start);
      if (end < 0) this.fail('unterminated asset path');
      this.at = end + close.length;
      return { kind: 'asset', value: s.slice(start, end) };
    }
    if (ch === '<') {
      const end = s.indexOf('>', this.at);
      if (end < 0) this.fail('unterminated path');
      const value = s.slice(this.at + 1, end);
      this.at = end + 1;
      return { kind: 'path', value };
    }
    NUMBER.lastIndex = this.at;
    const number = NUMBER.exec(s);
    if (number !== null) {
      this.at += number[0].length;
      return { kind: 'number', value: number[0] === '-inf' ? -Infinity : Number(number[0]) };
    }
    IDENT.lastIndex = this.at;
    const ident = IDENT.exec(s);
    if (ident !== null) {
      this.at += ident[0].length;
      return { kind: 'ident', text: ident[0] };
    }
    if (PUNCT.includes(ch)) {
      this.at++;
      return { kind: 'punct', text: ch };
    }
    return this.fail(`unexpected character ${JSON.stringify(ch)}`);
  }
}
