/** Sheet primitives and writers shared by the support drawings: an A3 sheet in mm (y up), lines / circles / text, SVG and a minimal DXF; byte-deterministic. */

export const SHEET: readonly [number, number] = [420, 297];
export const VIEW_HEIGHT = 200;
export const SCALES = [5, 10, 20, 25, 50, 100] as const;
export type Primitive =
  | { readonly kind: 'line'; readonly a: readonly [number, number]; readonly b: readonly [number, number] }
  | { readonly kind: 'circle'; readonly c: readonly [number, number]; readonly r: number }
  | { readonly kind: 'text'; readonly at: readonly [number, number]; readonly size: number; readonly text: string };

export const n = (value: number): string => (Math.round(value * 1000) / 1000).toString();

export function rect(x0: number, y0: number, x1: number, y1: number): Primitive[] {
  return [
    { kind: 'line', a: [x0, y0], b: [x1, y0] },
    { kind: 'line', a: [x1, y0], b: [x1, y1] },
    { kind: 'line', a: [x1, y1], b: [x0, y1] },
    { kind: 'line', a: [x0, y1], b: [x0, y0] },
  ];
}

const escapeXml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function toSvg(primitives: readonly Primitive[], title: string): string {
  const flip = (value: number): string => n(SHEET[1] - value);
  const body = primitives.map((p) =>
    p.kind === 'line'
      ? `<line x1="${n(p.a[0])}" y1="${flip(p.a[1])}" x2="${n(p.b[0])}" y2="${flip(p.b[1])}"/>`
      : p.kind === 'circle'
        ? `<circle cx="${n(p.c[0])}" cy="${flip(p.c[1])}" r="${n(p.r)}"/>`
        : `<text x="${n(p.at[0])}" y="${flip(p.at[1])}" font-size="${n(p.size)}" stroke="none" fill="#000">${escapeXml(p.text)}</text>`,
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SHEET[0]}mm" height="${SHEET[1]}mm" viewBox="0 0 ${SHEET[0]} ${SHEET[1]}"><title>${escapeXml(title)}</title><g fill="none" stroke="#000" stroke-width="0.25" font-family="monospace">${body.join('')}</g></svg>\n`;
}

export function toDxf(primitives: readonly Primitive[]): string {
  const rows = ['0', 'SECTION', '2', 'ENTITIES'];
  for (const p of primitives) {
    if (p.kind === 'line') rows.push('0', 'LINE', '8', '0', '10', n(p.a[0]), '20', n(p.a[1]), '11', n(p.b[0]), '21', n(p.b[1]));
    else if (p.kind === 'circle') rows.push('0', 'CIRCLE', '8', '0', '10', n(p.c[0]), '20', n(p.c[1]), '40', n(p.r));
    else rows.push('0', 'TEXT', '8', '0', '10', n(p.at[0]), '20', n(p.at[1]), '40', n(p.size), '1', p.text);
  }
  rows.push('0', 'ENDSEC', '0', 'EOF');
  return `${rows.join('\n')}\n`;
}
