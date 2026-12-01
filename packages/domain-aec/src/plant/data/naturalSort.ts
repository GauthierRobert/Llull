/** Natural tag order (plant 08 DAT §5.9): digit runs compare as integers, then code points, so `P-2` sorts before `P-10`. */

const isDigit = (code: number): boolean => code >= 48 && code <= 57;

/** End of the run of digits (or of non-digits) that starts at `from`. */
function runEnd(text: string, from: number): number {
  const digits = isDigit(text.charCodeAt(from));
  let end = from + 1;
  while (end < text.length && isDigit(text.charCodeAt(end)) === digits) end += 1;
  return end;
}

/** Digit runs by value (leading zeros ignored), a tie by length (fewer leading zeros first). */
function compareDigits(a: string, ai: number, ae: number, b: string, bi: number, be: number): number {
  let as = ai;
  let bs = bi;
  while (as < ae - 1 && a.charCodeAt(as) === 48) as += 1;
  while (bs < be - 1 && b.charCodeAt(bs) === 48) bs += 1;
  const significantA = ae - as;
  const significantB = be - bs;
  if (significantA !== significantB) return significantA < significantB ? -1 : 1;
  for (let offset = 0; offset < significantA; offset += 1) {
    const delta = a.charCodeAt(as + offset) - b.charCodeAt(bs + offset);
    if (delta !== 0) return delta < 0 ? -1 : 1;
  }
  return ae - ai === be - bi ? 0 : ae - ai < be - bi ? -1 : 1;
}

export function naturalCompare(a: string, b: string): number {
  if (a === b) return 0;
  let ai = 0;
  let bi = 0;
  while (ai < a.length && bi < b.length) {
    const ae = runEnd(a, ai);
    const be = runEnd(b, bi);
    const bothDigits = isDigit(a.charCodeAt(ai)) && isDigit(b.charCodeAt(bi));
    const same = ae - ai === be - bi && a.startsWith(b.slice(bi, be), ai);
    if (!same) {
      if (bothDigits) return compareDigits(a, ai, ae, b, bi, be);
      return a.slice(ai, ae) < b.slice(bi, be) ? -1 : 1;
    }
    ai = ae;
    bi = be;
  }
  return ai >= a.length && bi >= b.length ? 0 : ai >= a.length ? -1 : 1;
}
