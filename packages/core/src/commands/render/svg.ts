import type { ImageEntity, Vec3 } from '../../model/types';
import type { PixelStage, Polygon3D } from './types';
import { add3, dot3, scale3 } from '../../lib/vec3';
import { type Camera, type Projector, type RenderLight, cameraBasis, makeProjector, shade } from './camera';
import { underlaySvg } from './underlays';
import { rasterLayer } from './raster';
import { PRESENTATION_BACKGROUND } from './presentationLook';
import type { PresentationRequest } from './presentationRequest';

/** Raster mode of buildSvg: the scene radius (outline / bias scale) and an optional replacement of the reference per-pixel stage. */
export interface RasterSettings {
  readonly radius: number;
  readonly pixels?: PixelStage;
  /** Presentation look: the raster is drawn with it (no sun shadows or site sky) and the SVG root says so. */
  readonly look?: PresentationRequest;
  /** With `look`: the background is the vertical grey gradient instead of the flat `background` colour. */
  readonly gradient?: boolean;
}

const GRADIENT_ID = 'llull-background';
const gradientDefs = (): string =>
  `  <defs><linearGradient id="${GRADIENT_ID}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${PRESENTATION_BACKGROUND[0]}"/><stop offset="1" stop-color="${PRESENTATION_BACKGROUND[1]}"/></linearGradient></defs>`;

/** Round to 2 decimals (SVG coordinates and labels). */
export function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export const DEFAULT_BACKGROUND = '#1a1a2e';

/** Wrap `layers` in a `width`×`height` SVG with `background` (a CSS color; `null` for none). */
export function svgDocument(
  width: number,
  height: number,
  layers: string[],
  background: string | null = DEFAULT_BACKGROUND,
  rootAttributes = '',
): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"${rootAttributes}>`,
    ...(background === null ? [] : [`  <rect width="${width}" height="${height}" fill="${background}"/>`]),
    ...layers,
    '</svg>',
  ].join('\n');
}

/** `<line>` between two screen points (coordinates rounded to 2 decimals); `attributes` is appended as is. */
export function svgLine(from: readonly [number, number], to: readonly [number, number], attributes = ''): string {
  const extra = attributes === '' ? '' : ` ${attributes}`;
  return `<line x1="${r2(from[0])}" y1="${r2(from[1])}" x2="${r2(to[0])}" y2="${r2(to[1])}"${extra}/>`;
}

/** `<circle r="3">` at a screen point (coordinates rounded to 2 decimals); `attributes` is appended as is. */
export function svgDot(center: readonly [number, number], attributes: string): string {
  return `<circle cx="${r2(center[0])}" cy="${r2(center[1])}" r="3" ${attributes}/>`;
}

/** Build the complete SVG string. */
export function buildSvg(
  polygons: Polygon3D[],
  underlays: readonly ImageEntity[],
  cam: Camera,
  orthoHalf: number,
  width: number,
  height: number,
  viewName: string,
  entityCount: number,
  background: string | null = DEFAULT_BACKGROUND,
  raster: RasterSettings | null = null,
  caption = true,
  light?: RenderLight,
): string {
  const perspective = cam.fovDeg !== undefined;
  const project = makeProjector(cam, orthoHalf, width, height);
  // Painter's algorithm: `depth` grows away from the camera, so draw farthest first so nearer
  // faces paint on top. Strokes (2D) always draw on top; image underlays sit below everything.
  // Back faces first: on a closed solid they are always hidden by its own front faces, so drawing them under every front face keeps a thin
  // sheet's underside from showing through its top when the two triangulations sort differently.
  const fwd = cameraBasis(cam).fwd;
  const facingAway = (p: Polygon3D): number => (p.loops === undefined && dot3(p.normal, fwd) > 1e-9 ? 1 : 0);
  const filled = polygons.filter((p) => !p.stroke).sort((a, b) => facingAway(b) - facingAway(a) || b.depth - a.depth);
  const stroked = polygons.filter((p) => p.stroke);
  const hasCap = raster === null && filled.some((p) => p.loops !== undefined);
  const gradient = raster?.look !== undefined && raster.gradient === true;
  return svgDocument(
    width,
    height,
    [
      ...(gradient ? [gradientDefs()] : []),
      ...(hasCap ? [HATCH_PATTERN] : []),
      ...(perspective ? [] : [buildGroundGrid(project, cam.target, orthoHalf), ...underlays.map((image) => underlaySvg(image, project))]),
      ...(raster === null
        ? [...filled, ...stroked].map((poly) => polygonSvg(poly, project, light))
        : filled.length === 0 && !perspective && raster.pixels === undefined
          ? stroked.map((poly) => polygonSvg(poly, project, light))
          : [
              rasterLayer(
                [...filled, ...stroked],
                cam,
                orthoHalf,
                width,
                height,
                raster.radius,
                raster.pixels,
                raster.look === undefined ? light : undefined,
                raster.look,
              ),
            ]),
      ...(caption
        ? [
            ...(perspective ? [] : [buildAxisTriad(project, cam.target, width, height, orthoHalf)]),
            `  <text x="8" y="20" font-family="monospace" font-size="13" fill="#aaaacc">${viewName.toUpperCase()} | ${entityCount} entit${entityCount === 1 ? 'y' : 'ies'}</text>`,
          ]
        : []),
    ],
    gradient ? `url(#${GRADIENT_ID})` : background,
    raster?.look === undefined ? '' : ' data-look="presentation"',
  );
}

const HATCH_PATTERN =
  '  <defs><pattern id="llull-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">' +
  '<line x1="0" y1="0" x2="0" y2="6" stroke="#000000" stroke-opacity="0.4" stroke-width="1"/></pattern></defs>';

/** `#rrggbb` blended 45 % toward white, so a cut face reads brighter than the shaded body. */
function lighten(color: string): string {
  const hex = color.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return color;
  const channel = (i: number): number => Math.round(parseInt(hex.substring(i, i + 2), 16) * 0.55 + 255 * 0.45);
  return `rgb(${channel(0)},${channel(2)},${channel(4)})`;
}

const screenPoints = (verts: readonly Vec3[], project: Projector, separator: string): string =>
  verts
    .map((vertex) => {
      const [sx, sy] = project(vertex);
      return `${r2(sx)},${r2(sy)}`;
    })
    .join(separator);

const screenPath = (loop: readonly Vec3[], project: Projector): string => `M${screenPoints(loop, project, 'L')}Z`;

/** Section cap: flat light fill with a dark outline and a diagonal hatch on top. */
function capSvg(loops: readonly Vec3[][], color: string, project: Projector): string {
  const d = loops.map((loop) => screenPath(loop, project)).join('');
  return (
    `  <path d="${d}" fill="${lighten(color)}" fill-rule="evenodd" stroke="#111111" stroke-width="1.2" stroke-linejoin="round"/>` +
    `<path d="${d}" fill="url(#llull-hatch)" fill-rule="evenodd" stroke="none"/>`
  );
}

/** Stroke width (px) that bridges the gaps left by decimating an entity by `ratio`. */
function gapBridgeWidth(poly: Polygon3D, project: Projector): number {
  const [a, b] = poly.verts;
  if (!a || !b || !poly.inflate) return 0.5;
  const [ax, ay] = project(a);
  const [bx, by] = project(b);
  return Math.min(4, 0.5 + (Math.sqrt(poly.inflate) - 1) * Math.hypot(ax - bx, ay - by));
}

function polygonSvg(poly: Polygon3D, project: Projector, light?: RenderLight): string {
  if (poly.loops) return capSvg(poly.loops, poly.color, project);
  const points = screenPoints(poly.verts, project, ' ');
  if (poly.stroke)
    return `  <polyline points="${points}" fill="none" stroke="${poly.color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`;
  const fill = shade(poly.normal, poly.color, light);
  if (poly.seamless) return `  <polygon points="${points}" fill="${fill}" stroke="${fill}" stroke-width="0.6" stroke-linejoin="round"/>`;
  if (poly.inflate)
    return `  <polygon points="${points}" fill="${fill}" stroke="${fill}" stroke-width="${r2(gapBridgeWidth(poly, project))}" stroke-linejoin="round"/>`;
  return `  <polygon points="${points}" fill="${fill}" stroke="rgba(0,0,0,0.25)" stroke-width="0.5"/>`;
}

/** A faint 5-line ground grid in the XY plane (Z=0), centred on the camera target. */
function buildGroundGrid(project: Projector, target: Vec3, orthoHalf: number): string {
  const GRID_LINES = 5;
  const step = (orthoHalf * 2) / GRID_LINES;
  const [cx, cy] = target;
  const at = (x: number, y: number): [number, number] => project([cx + x, cy + y, 0]);
  const gridLine = (a: [number, number], b: [number, number]): string => svgLine(a, b, 'stroke="#333355" stroke-width="0.5"');
  const parts: string[] = [];
  for (let i = 0; i <= GRID_LINES; i++) {
    const offset = -orthoHalf + step * i;
    parts.push(gridLine(at(-orthoHalf, offset), at(orthoHalf, offset))); // constant Y
    parts.push(gridLine(at(offset, -orthoHalf), at(offset, orthoHalf))); // constant X
  }
  return `  <g id="grid">${parts.join('')}</g>`;
}

/** Small RGB axis triad at the bottom-left corner. */
function buildAxisTriad(project: Projector, origin: Vec3, width: number, height: number, orthoHalf: number): string {
  const armLen = orthoHalf * 0.15;
  const axes: [Vec3, string, string][] = [
    [add3(origin, scale3([1, 0, 0], armLen)), '#ff4444', 'X'],
    [add3(origin, scale3([0, 1, 0], armLen)), '#44ff44', 'Y'],
    [add3(origin, scale3([0, 0, 1], armLen)), '#4488ff', 'Z'],
  ];
  const [osx, osy] = project(origin);
  // Draw the triad in the bottom-left corner by offsetting screen coords.
  const triadX = 40;
  const triadY = height - 40;
  const triadScale = 30;
  const parts: string[] = [];
  for (const [tip, color, label] of axes) {
    const [tsx, tsy] = project(tip);
    const tx = r2(triadX + ((tsx - osx) / (width / 2)) * triadScale);
    const ty = r2(triadY + ((tsy - osy) / (height / 2)) * triadScale);
    parts.push(svgLine([triadX, triadY], [tx, ty], `stroke="${color}" stroke-width="2"`));
    parts.push(`<text x="${tx}" y="${ty}" font-family="monospace" font-size="10" fill="${color}">${label}</text>`);
  }
  return `  <g id="axis-triad">${parts.join('')}</g>`;
}

/** Inner XML of a `<svg>` document (outer open/close tags stripped). */
export function extractSvgInner(svg: string): string {
  const openEnd = svg.indexOf('>');
  if (openEnd === -1) return svg;
  const closeStart = svg.lastIndexOf('</svg>');
  return svg.substring(openEnd + 1, closeStart === -1 ? undefined : closeStart);
}

/** `svg` with `overlay` inserted just before its closing `</svg>` tag. */
export function appendBeforeClose(svg: string, overlay: string): string {
  return svg.replace('</svg>', `${overlay}\n</svg>`);
}
