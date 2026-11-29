import { describe, it, expect } from 'vitest';
import { decodeSeries, encodeSeries, SERIES_MAX_TAGS, type SeriesSamples } from '@lib/seriesCodec';
import { formatDataTime, parseDataTime } from '@lib/dataTime';

const samples: SeriesSamples = {
  tags: [
    { tag: 'b', t: Float64Array.of(1, 2, 2), v: Float64Array.of(0.5, -1, 7) },
    { tag: 'a', t: Float64Array.of(10), v: Float64Array.of(3) },
  ],
};

const problem = (bytes: Uint8Array, max?: number): string => {
  const out = decodeSeries(bytes, max);
  return out.ok ? '' : out.problem;
};

describe('series codec', () => {
  it('encodes the exact bytes of the contract and round trips (tags sorted ascending)', () => {
    const bytes = encodeSeries(samples);
    expect([...bytes.subarray(0, 4)]).toEqual([0x4c, 0x4c, 0x54, 0x53]);
    const view = new DataView(bytes.buffer);
    expect(view.getUint32(4, true)).toBe(1);
    expect(view.getUint32(8, true)).toBe(2);
    expect(view.getUint32(12, true)).toBe(1);
    expect(String.fromCharCode(bytes[16] as number)).toBe('a');
    expect(view.getUint32(17, true)).toBe(1);
    expect(view.getFloat64(21, true)).toBe(10);
    expect(view.getFloat64(29, true)).toBe(3);
    const out = decodeSeries(bytes);
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.samples.tags.map((entry) => entry.tag)).toEqual(['a', 'b']);
      expect([...(out.samples.tags[1]?.v ?? [])]).toEqual([0.5, -1, 7]);
    }
    expect(encodeSeries(samples)).toEqual(bytes);
  });

  it('refuses malformed input with a problem and never throws', () => {
    const good = encodeSeries(samples);
    expect(problem(good.subarray(0, 5))).toContain('bad magic');
    expect(problem(Uint8Array.of(...good.subarray(0, 4).map((b) => b + 1), ...good.subarray(4)))).toContain('bad magic');
    const version = good.slice();
    version[4] = 2;
    expect(problem(version)).toContain('version 2');
    const many = good.slice();
    new DataView(many.buffer).setUint32(8, SERIES_MAX_TAGS + 1, true);
    expect(problem(many)).toContain('tag count');
    expect(problem(good.subarray(0, good.length - 1))).toContain('truncated');
    expect(problem(Uint8Array.of(...good, 0))).toContain('trailing');
    expect(problem(good, 3)).toContain('more than 3 samples');
    const huge = good.slice();
    new DataView(huge.buffer).setUint32(17, 0xffffffff, true);
    expect(problem(huge)).toContain('more than');
    expect(problem(good.subarray(0, 17))).toContain('tag 0');
    expect(problem(good.subarray(0, 12))).toContain('truncated tag header');
    const zeroName = good.slice();
    new DataView(zeroName.buffer).setUint32(12, 0, true);
    expect(problem(zeroName)).toContain('bad name length');
  });

  it('refuses bad utf-8, unsorted tags, descending times and non-finite numbers', () => {
    const badName = encodeSeries({ tags: [{ tag: 'a', t: Float64Array.of(1), v: Float64Array.of(1) }] });
    badName[16] = 0xff;
    expect(problem(badName)).toContain('utf-8');
    const dup = encodeSeries({
      tags: [
        { tag: 'a', t: Float64Array.of(1), v: Float64Array.of(1) },
        { tag: 'b', t: Float64Array.of(1), v: Float64Array.of(1) },
      ],
    });
    dup[41] = dup[16] as number; // second tag named like the first
    expect(problem(dup)).toContain('ascending order');
    const down = encodeSeries({ tags: [{ tag: 'a', t: Float64Array.of(2, 1), v: Float64Array.of(1, 1) }] });
    expect(problem(down)).toContain('not ascending');
    const nan = encodeSeries({ tags: [{ tag: 'a', t: Float64Array.of(1), v: Float64Array.of(Number.NaN) }] });
    expect(problem(nan)).toContain('non-finite');
  });
});

describe('data times', () => {
  it('parses ISO-8601 with an offset, epoch ms numbers and numeric strings', () => {
    expect(parseDataTime('2026-11-28T10:00:00Z')).toBe(Date.UTC(2026, 10, 28, 10));
    expect(parseDataTime('2026-11-28T11:00:00+01:00')).toBe(Date.UTC(2026, 10, 28, 10));
    expect(parseDataTime('2026-11-28 05:30-0430')).toBe(Date.UTC(2026, 10, 28, 10));
    expect(parseDataTime('2026-11-28T10:00:00.250Z')).toBe(Date.UTC(2026, 10, 28, 10) + 250);
    expect(parseDataTime(1500)).toBe(1500);
    expect(parseDataTime('1500.5')).toBe(1500.5);
    expect(formatDataTime(Date.UTC(2026, 10, 28, 10))).toBe('2026-11-28T10:00:00.000Z');
    expect(formatDataTime(1e300)).toBe('1e+300');
  });

  it('refuses local times, impossible dates, wild offsets and non-times', () => {
    for (const bad of [
      '2026-11-28T10:00:00',
      '2026-02-30T10:00:00Z',
      '2026-13-01T10:00:00Z',
      '2026-11-28T24:00:00Z',
      '2026-11-28T10:00:00+25:00',
      'noon',
      '',
      'NaN',
    ]) {
      expect(parseDataTime(bad)).toBeNull();
    }
    expect(parseDataTime(Number.NaN)).toBeNull();
    expect(parseDataTime(1e17)).toBeNull();
    expect(parseDataTime(null)).toBeNull();
  });
});
