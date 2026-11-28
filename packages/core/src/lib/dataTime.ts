/**
 * Data times of the digital-twin slice (RV1 §5g RV-M7): ISO-8601 with an explicit offset, or epoch milliseconds. Never reads the host clock and
 * never accepts a local time without an offset.
 */

const ISO = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?([Zz]|[+-]\d{2}(?::?\d{2})?)$/;
const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
/** The JavaScript Date range, in milliseconds. */
const MAX_MS = 8.64e15;

function isoMs(text: string): number | null {
  const m = ISO.exec(text);
  if (m === null) return null;
  const [year, month, day, hour, minute] = [1, 2, 3, 4, 5].map((i) => Number(m[i]));
  const second = m[6] === undefined ? 0 : Number(m[6]);
  const fraction = m[7] === undefined ? 0 : Number(m[7]);
  if ((month as number) < 1 || (month as number) > 12 || (hour as number) > 23 || (minute as number) > 59 || second > 59) return null;
  const date = new Date(0);
  date.setUTCFullYear(year as number, (month as number) - 1, day as number);
  if (date.getUTCMonth() !== (month as number) - 1) return null;
  const zone = m[8] as string;
  let offsetMinutes = 0;
  if (zone !== 'Z' && zone !== 'z') {
    const digits = zone.replace(':', '');
    offsetMinutes =
      (zone.startsWith('-') ? -1 : 1) * (Number(digits.slice(1, 3)) * 60 + (digits.length > 3 ? Number(digits.slice(3, 5)) : 0));
    if (Math.abs(offsetMinutes) > 18 * 60) return null;
  }
  const base = Date.UTC(year as number, (month as number) - 1, day as number, hour as number, minute as number, second);
  const ms = base - offsetMinutes * 60_000 + Math.round(fraction * 1e6) / 1e3;
  return Number.isFinite(ms) && Math.abs(ms) <= MAX_MS ? ms : null;
}

/** Epoch milliseconds of `value` (ISO-8601 with offset, a finite number, or a numeric string), or null when it is none of those. */
export function parseDataTime(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= MAX_MS ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (NUMERIC.test(text)) return parseDataTime(Number(text));
  return isoMs(text);
}

/** `ms` as an ISO-8601 UTC string, or its decimal text when outside the Date range. */
export function formatDataTime(ms: number): string {
  return Number.isFinite(ms) && Math.abs(ms) <= MAX_MS ? new Date(ms).toISOString() : String(ms);
}
