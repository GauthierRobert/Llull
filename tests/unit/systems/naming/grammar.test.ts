/** The tag grammar engine (TR-SVC-14): format / parse are inverse, parse is total with error positions, next number counting. */
import { describe, expect, it } from 'vitest';
import { BUILTIN_GRAMMARS } from '@aec/systems/naming/builtin';
import { formatTag, nextTag, parseTag, sequenceSegment, valueProblem, type TagGrammar } from '@aec/systems/naming/grammar';
import { grammarProblem } from '@aec/systems/naming/segmentSchema';
import { compilePattern, fullMatch, matchLengths } from '@aec/systems/naming/pattern';

const grammar = (id: string): TagGrammar => BUILTIN_GRAMMARS[id] as TagGrammar;

describe('format and parse', () => {
  it('formats the built-in grammars and reads them back', () => {
    const cases: Array<[string, Record<string, string | number>, string]> = [
      ['support', { sequence: 42 }, 'HS-0042'],
      ['iso81346', { classLetter: 'P', sequence: 101 }, '-P101'],
      ['kks', { plant: 1, system: 'LAB', systemNumber: 10, equipmentCode: 'AA', sequence: 1 }, '1LAB10AA001'],
      ['lineNumber', { dn: 100, service: 'P', sequence: 1001, spec: 'CS150' }, '100-P-1001-CS150'],
      ['room', { building: 'A', level: 1, sequence: 101 }, 'A-01-101'],
      ['cable', { type: 'P', sequence: 7 }, 'C-P-0007'],
      ['duct', { system: 'SA', sequence: 12 }, 'D-SA-012'],
      ['tray', { area: 'A1', sequence: 3 }, 'CT-A1-003'],
      ['drawing', { discipline: 'P', type: 'PL', sequence: 1 }, 'P-PL-0001'],
    ];
    for (const [id, values, tag] of cases) {
      expect(formatTag(grammar(id), values)).toEqual({ ok: true, tag });
      expect(parseTag(grammar(id), tag)).toEqual({ ok: true, values });
    }
  });

  it('names the field that cannot be written', () => {
    expect(formatTag(grammar('duct'), { system: 'XX', sequence: 1 })).toMatchObject({ ok: false, field: 'system' });
    expect(formatTag(grammar('duct'), { system: 'SA' })).toMatchObject({ ok: false, field: 'sequence' });
    expect(formatTag(grammar('support'), { sequence: 12345 })).toMatchObject({ ok: false, field: 'sequence' });
    expect(formatTag(grammar('support'), { sequence: -1 })).toMatchObject({ ok: false, field: 'sequence' });
    expect(formatTag(grammar('kks'), { plant: 1, system: 'la', systemNumber: 10, equipmentCode: 'AA', sequence: 1 })).toMatchObject({
      ok: false,
      field: 'system',
    });
    expect(formatTag({ id: 'b', segments: [{ kind: 'number', name: 'n', min: 5, max: 9 }] }, { n: 4 })).toMatchObject({ ok: false });
    expect(formatTag({ id: 'b', segments: [{ kind: 'number', name: 'n', min: 5, max: 9 }] }, { n: 10 })).toMatchObject({ ok: false });
    expect(formatTag({ id: 'b', segments: [{ kind: 'number', name: 'n', min: 5, max: 9 }] }, { n: '7' })).toEqual({ ok: true, tag: '7' });
  });

  it('parse is total: the furthest failing position and what was expected', () => {
    expect(parseTag(grammar('support'), 'HS-00A2')).toMatchObject({ ok: false, position: 3 });
    expect(parseTag(grammar('support'), 'HX-0001')).toMatchObject({ ok: false, position: 0 });
    expect(parseTag(grammar('support'), 'HS-0001x')).toMatchObject({ ok: false, position: 7, expected: 'end of tag' });
    expect(parseTag(grammar('support'), '')).toMatchObject({ ok: false, position: 0 });
    expect(parseTag(grammar('duct'), 'D-ZZ-001')).toMatchObject({ ok: false, position: 2 });
    expect(parseTag(grammar('support'), 'x'.repeat(300))).toMatchObject({ ok: false });
    const bad = parseTag(grammar('support'), 'HS-0001x');
    expect(bad.ok ? '' : bad.message).toContain('expected end of tag');
  });

  it('backtracks over enum values and digit runs', () => {
    const tricky: TagGrammar = {
      id: 't',
      separator: '',
      segments: [
        { kind: 'enum', name: 'a', values: ['A', 'AB'] },
        { kind: 'number', name: 'n' },
        { kind: 'reference', name: 'r', pattern: '[0-9]+[A-Z]' },
      ],
    };
    expect(parseTag(tricky, 'AB12345Z')).toMatchObject({ ok: true });
    expect(parseTag(tricky, 'A1B')).toMatchObject({ ok: false });
  });

  it('refuses a digit run past the number bounds', () => {
    const bounded: TagGrammar = { id: 'b', segments: [{ kind: 'number', name: 'n', max: 9 }] };
    expect(parseTag(bounded, '12')).toMatchObject({ ok: false });
    expect(parseTag(bounded, '7')).toEqual({ ok: true, values: { n: 7 } });
  });

  it('is bounded: a pathological grammar ends with an error, not a hang', () => {
    const wide: TagGrammar = {
      id: 'w',
      separator: '',
      segments: Array.from({ length: 12 }, (_, index) => ({ kind: 'reference' as const, name: `r${index}`, pattern: 'a+' })),
    };
    expect(parseTag(wide, `${'a'.repeat(40)}!`)).toMatchObject({ ok: false });
  });
});

describe('sequence and next number', () => {
  it('counts the marked segment, else the last number', () => {
    expect(sequenceSegment(grammar('kks'))?.name).toBe('sequence');
    expect(
      sequenceSegment({
        id: 'x',
        segments: [
          { kind: 'number', name: 'a' },
          { kind: 'number', name: 'b' },
        ],
      })?.name,
    ).toBe('b');
    expect(sequenceSegment({ id: 'x', segments: [{ kind: 'literal', text: 'x' }] })).toBeUndefined();
  });

  it('takes the next free number among the tags that agree on the fixed fields', () => {
    const taken = ['D-SA-001', 'D-SA-004', 'D-RA-009', 'junk'];
    expect(nextTag(grammar('duct'), { system: 'SA' }, taken)).toEqual({ tag: 'D-SA-005', values: { system: 'SA', sequence: 5 } });
    expect(nextTag(grammar('duct'), { system: 'EA' }, taken)).toMatchObject({ tag: 'D-EA-001' });
    expect(nextTag(grammar('duct'), {}, taken)).toMatchObject({ problem: expect.stringContaining('system') });
    expect(
      nextTag(
        {
          id: 'l',
          segments: [
            { kind: 'literal', text: 'x' },
            { kind: 'enum', name: 'e', values: ['a'] },
          ],
        },
        { e: 'a' },
        [],
      ),
    ).toMatchObject({ problem: expect.stringContaining('no number') });
    expect(nextTag({ id: 'm', segments: [{ kind: 'number', name: 'n', min: 100 }] }, {}, [])).toMatchObject({ tag: '100' });
  });

  it('validates grammars', () => {
    expect(grammarProblem({ segments: [{ kind: 'literal', text: 'x' }] })).toContain('no field');
    expect(
      grammarProblem({
        segments: [
          { kind: 'number', name: 'a' },
          { kind: 'number', name: 'a' },
        ],
      }),
    ).toContain('twice');
    expect(grammarProblem({ segments: [{ kind: 'enum', name: 'a', values: ['x', 'x'] }] })).toContain('repeat');
    expect(grammarProblem({ segments: [{ kind: 'reference', name: 'a', pattern: '(' }] })).toContain('non-capturing');
    expect(grammarProblem({ segments: [{ kind: 'reference', name: 'a', pattern: '(a)' }] })).toContain('non-capturing');
    expect(
      grammarProblem({
        segments: [
          { kind: 'number', name: 'a', sequence: true },
          { kind: 'number', name: 'b', sequence: true },
        ],
      }),
    ).toContain('at most one');
    expect(grammarProblem({ segments: [{ kind: 'number', name: 'a', min: 3, max: 2 }] })).toContain('min');
    expect(grammarProblem(grammar('duct'))).toBeNull();
    expect(valueProblem({ kind: 'enum', name: 'e', values: ['a'] }, 'b')).toContain('not one of');
  });
});

describe('the pattern matcher (linear time)', () => {
  const stepsOf = (pattern: string, text: string): { steps: number; states: number } => {
    const compiled = compilePattern(pattern);
    if (!compiled.ok) throw new Error(compiled.problem);
    return { steps: matchLengths(compiled.pattern, text, 0).steps, states: compiled.pattern.states.length };
  };

  it('the patterns that took seconds to minutes in a backtracking engine cost at most states x length on a 256 character tag', () => {
    const tag = `${'a'.repeat(255)}!`;
    for (const pattern of [
      `${'a?'.repeat(28)}b`,
      `${'a{0,4}'.repeat(12)}b`,
      `.*.*${'a{0,9}'.repeat(6)}b`,
      `${'[a-z]*'.repeat(10)}0`,
      '(?:a+)+Z',
      '(?:a|aa)+b',
    ]) {
      const { steps, states } = stepsOf(pattern, tag);
      expect(steps, pattern).toBeLessThanOrEqual(states * 257 * 2);
      const compiled = compilePattern(pattern);
      expect(compiled.ok && fullMatch(compiled.pattern, tag)).toBe(false);
    }
  });

  it('agrees with RegExp on the supported syntax', () => {
    const cases: Array<[string, string[]]> = [
      ['[A-Z]{3}\\d+', ['ABC12', 'AB1', 'ABCD1', 'ABC']],
      ['(?:ab|c)*d?', ['', 'abcab', 'abd', 'x']],
      ['[^a-c]+\\.', ['xyz.', 'abc.', 'x']],
      ['a{2,4}', ['a', 'aa', 'aaaa', 'aaaaa']],
      ['\\w+-\\w+', ['ab-cd', 'ab-', '-']],
      ['.+\\s?\\S', ['ab c', 'a', ' ']],
      ['[\\]\\-x]+', [']-x', 'a']],
    ];
    for (const [pattern, texts] of cases) {
      const compiled = compilePattern(pattern);
      expect(compiled.ok, pattern).toBe(true);
      for (const text of texts)
        expect(compiled.ok && fullMatch(compiled.pattern, text), `${pattern} ${JSON.stringify(text)}`).toBe(
          new RegExp(`^(?:${pattern})$`).test(text),
        );
    }
  });

  it('lists every matching length longest first and refuses what it does not support', () => {
    const compiled = compilePattern('a|ab|abc');
    expect(compiled.ok && matchLengths(compiled.pattern, 'abcd', 0).lengths).toEqual([3, 2, 1]);
    for (const bad of ['a\\', '{1}', '*', 'a{9999}', 'x'.repeat(600), '(?:a{1000}){1000}', ')', ']', '}'])
      expect(compilePattern(bad).ok, bad).toBe(false);
    const empty = compilePattern('a*');
    expect(empty.ok && fullMatch(empty.pattern, '')).toBe(true);
  });
});
