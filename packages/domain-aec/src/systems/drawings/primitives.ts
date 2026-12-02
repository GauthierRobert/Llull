/**
 * Drawing primitives in paper millimetres (x right, y up) and their two writers: SVG and DXF R12 print the same list, so both carry the same geometry. Numbers are
 * fixed-format and nothing reads a clock, so the bytes depend only on the input (byte-determinism of TR-S3P-15, as the piping GA writer). Pure.
 */

import { n, svgText } from '@core/geometry/drawingSvg';
import type { Vec2 } from '@core/model/vectors';
import { DxfWriter, assembleDxf, dxfLayerName, type DxfLineType } from '@lib/dxfWriter';
import { escapeXml } from '@lib/escapeXml';
import type { Colour } from './model';

export type Stroke = 'visible' | 'hidden' | 'centre' | 'thin' | 'dim' | 'frame' | 'rev';

interface Base {
  readonly layer: string;
  readonly stroke: Stroke;
  readonly colour: Colour;
}

export type DrawPrimitive =
  | (Base & { readonly t: 'line'; readonly a: Vec2; readonly b: Vec2 })
  | (Base & { readonly t: 'poly'; readonly points: readonly Vec2[]; readonly closed: boolean; readonly fill?: Colour })
  | (Base & { readonly t: 'circle'; readonly c: Vec2; readonly r: number })
  | (Base & {
      readonly t: 'text';
      readonly at: Vec2;
      readonly size: number;
      readonly text: string;
      readonly anchor: 'start' | 'middle' | 'end';
      /** Degrees counter-clockwise. */
      readonly rotation: number;
    });

export const COLOUR_HEX: Readonly<Record<Colour, string>> = {
  black: '#000000',
  red: '#dd0000',
  green: '#008800',
  blue: '#0000cc',
  cyan: '#008b8b',
  magenta: '#aa00aa',
  yellow: '#b8a000',
  grey: '#808080',
  orange: '#e07000',
};

/** AutoCAD Color Index of each colour. */
const COLOUR_ACI: Readonly<Record<Colour, number>> = {
  black: 7,
  red: 1,
  green: 3,
  blue: 5,
  cyan: 4,
  magenta: 6,
  yellow: 2,
  grey: 8,
  orange: 30,
};

const STYLE =
  '.visible{fill:none;stroke-width:0.5}.hidden{fill:none;stroke-width:0.3;stroke-dasharray:2 1}.centre{fill:none;stroke-width:0.18;stroke-dasharray:6 1 1 1}' +
  '.thin{fill:none;stroke-width:0.18}.dim{fill:none;stroke-width:0.13}.frame{fill:none;stroke-width:0.4}.rev{fill:none;stroke-width:0.35}';

/** SVG document of a sheet of `width` x `height` mm. */
export function svgOf(primitives: readonly DrawPrimitive[], width: number, height: number, title: string): string {
  const flip = (point: Vec2): string => `${n(point[0])},${n(height - point[1])}`;
  const body = primitives.map((primitive): string => {
    const stroke = `stroke="${COLOUR_HEX[primitive.colour]}"`;
    switch (primitive.t) {
      case 'line':
        return `<line x1="${n(primitive.a[0])}" y1="${n(height - primitive.a[1])}" x2="${n(primitive.b[0])}" y2="${n(height - primitive.b[1])}" class="${primitive.stroke}" ${stroke}/>`;
      case 'poly': {
        const fill = primitive.fill === undefined ? '' : ` fill="${COLOUR_HEX[primitive.fill]}" fill-opacity="0.2"`;
        return `<${primitive.closed ? 'polygon' : 'polyline'} points="${primitive.points.map(flip).join(' ')}" class="${primitive.stroke}" ${stroke}${fill}/>`;
      }
      case 'circle':
        return `<circle cx="${n(primitive.c[0])}" cy="${n(height - primitive.c[1])}" r="${n(primitive.r)}" class="${primitive.stroke}" ${stroke}/>`;
      case 'text':
        return svgText(primitive.at[0], height - primitive.at[1], primitive.size, primitive.anchor, primitive.text, -primitive.rotation);
    }
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}" font-family="Helvetica, Arial, sans-serif">`,
    `<title>${escapeXml(title)}</title>`,
    `<style>${STYLE}</style>`,
    `<rect width="${width}" height="${height}" fill="#fff"/>`,
    ...body,
    '</svg>',
    '',
  ].join('\n');
}

const LINE_TYPES: readonly DxfLineType[] = [
  { name: 'DASHED', description: 'Dashed', lengths: [3, -1.5] },
  { name: 'CENTER', description: 'Centre line', lengths: [12, -2, 2, -2] },
];
const ANCHOR = { start: 'left', middle: 'center', end: 'right' } as const;

/** DXF R12 text of the same primitives (one layer per object kind and line style, mm). */
export function dxfOf(primitives: readonly DrawPrimitive[]): string {
  const colours: Record<string, number> = {};
  for (const primitive of primitives) {
    const name = dxfLayerName(primitive.layer);
    if (!Object.hasOwn(colours, name)) colours[name] = COLOUR_ACI[primitive.colour];
  }
  const writer = new DxfWriter(colours);
  for (const primitive of primitives) {
    switch (primitive.t) {
      case 'line':
        writer.line(primitive.layer, primitive.a, primitive.b);
        break;
      case 'poly':
        writer.polyline(primitive.layer, primitive.points, primitive.closed);
        break;
      case 'circle':
        writer.circle(primitive.layer, primitive.c, primitive.r);
        break;
      case 'text':
        writer.text(
          primitive.layer,
          primitive.at,
          primitive.size,
          primitive.text,
          ANCHOR[primitive.anchor],
          (primitive.rotation * Math.PI) / 180,
        );
        break;
    }
  }
  const lineType = (layer: string): string => (layer.endsWith('-HIDDEN') ? 'DASHED' : layer.endsWith('-CENTRE') ? 'CENTER' : 'CONTINUOUS');
  return `${assembleDxf('mm', writer, LINE_TYPES, lineType)}\n`;
}
