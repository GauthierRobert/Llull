/** Untrusted SVG text → drawable shapes in document space (units, y flip, transforms, groups, `use` applied). Pure, never throws. */

import type { DocumentUnit, Vec2 } from '../../model/types';
import { MM_PER_UNIT } from '../../model/units';
import { readXml, type XmlElement, type XmlError } from '../../lib/xmlRead';
import {
  type Matrix,
  apply,
  isAxisAligned,
  isSimilarity,
  lengthMm,
  multiply,
  parseNumberList,
  parseTransform,
  userNumber,
} from './svgMatrix';
import { parsePathData, type Subpath } from './svgPath';
import { type Chain, subpathChain } from './svgChain';
import type { Primitive } from './svgEmit';
import { paintOf, type Paint } from './svgPaint';

export const SVG_LIMITS = {
  maxChars: 20_000_000,
  maxDepth: 64,
  maxElements: 200_000,
  maxPathCommands: 2_000_000,
  maxEntities: 20_000,
  maxUseDepth: 4,
  maxVisits: 500_000,
  /** Curve samples of all outlines together (a Bézier counts 16, an arc / ellipse piece 32): bounds the sampling work. */
  maxSamplePoints: 2_000_000,
} as const;

export interface SceneItem {
  readonly primitive: Primitive;
  /** Layer name, or null for the default layer. */
  readonly layer: string | null;
  readonly color: string | null;
  readonly name: string | undefined;
}

export type SceneFailureCode =
  | 'SVG_IMPORT_TOO_LARGE'
  | 'SVG_IMPORT_TOO_DEEP'
  | 'SVG_IMPORT_TOO_MANY_ELEMENTS'
  | 'SVG_IMPORT_TOO_MANY_PATH_COMMANDS'
  | 'SVG_IMPORT_TOO_MANY_ENTITIES'
  | 'SVG_IMPORT_TOO_COMPLEX'
  | 'SVG_IMPORT_DTD_FORBIDDEN'
  | 'SVG_IMPORT_MALFORMED_XML'
  | 'SVG_IMPORT_NOT_SVG';

export type SceneResult =
  | { readonly ok: true; readonly items: SceneItem[]; readonly skipped: Map<string, number>; readonly scale: string }
  | { readonly ok: false; readonly code: SceneFailureCode; readonly message: string };

export interface SceneOptions {
  readonly sourceUnit: DocumentUnit | undefined;
  readonly documentUnit: DocumentUnit;
  readonly layersFromGroups: boolean;
}

const XML_FAILURES: Readonly<Record<string, SceneFailureCode>> = {
  XML_TOO_LARGE: 'SVG_IMPORT_TOO_LARGE',
  XML_ATTRIBUTE_TOO_LARGE: 'SVG_IMPORT_TOO_LARGE',
  XML_TOO_DEEP: 'SVG_IMPORT_TOO_DEEP',
  XML_TOO_MANY_ELEMENTS: 'SVG_IMPORT_TOO_MANY_ELEMENTS',
  XML_TOO_MANY_ATTRIBUTES: 'SVG_IMPORT_TOO_MANY_ELEMENTS',
  XML_TOO_MANY_NAMESPACES: 'SVG_IMPORT_TOO_MANY_ELEMENTS',
  XML_DTD_FORBIDDEN: 'SVG_IMPORT_DTD_FORBIDDEN',
};

const PX_MM = 25.4 / 96;

const attr = (el: XmlElement, name: string): string | undefined => el.attributes.find((a) => a.name === name)?.value;
const attrLocal = (el: XmlElement, local: string): string | undefined => el.attributes.find((a) => a.local === local)?.value;

/** Presentation property: the `style` declaration wins over the attribute. */
function property(el: XmlElement, name: string): string | undefined {
  const style = attr(el, 'style');
  if (style !== undefined) {
    for (const declaration of style.split(';')) {
      const colon = declaration.indexOf(':');
      if (colon > 0 && declaration.slice(0, colon).trim() === name) return declaration.slice(colon + 1).trim();
    }
  }
  return attr(el, name);
}

/** Matrix from SVG user units to document units: physical size from width / height + viewBox (or `sourceUnit`), y flipped about the viewBox bottom. */
function viewportMatrix(root: XmlElement, options: SceneOptions): { matrix: Matrix; scale: string } {
  const box = parseNumberList(attr(root, 'viewBox') ?? '');
  const vb =
    box !== null && box.length === 4 && (box[2] as number) > 0 && (box[3] as number) > 0 ? (box as [number, number, number, number]) : null;
  const positive = (text: string | undefined): number | null => {
    const value = lengthMm(text);
    return value !== null && value > 0 ? value : null;
  };
  const [widthMm, heightMm] = [positive(attr(root, 'width')), positive(attr(root, 'height'))];
  let [sx, sy] = [PX_MM, PX_MM];
  let scale = '1 user unit = 1 px (96 dpi)';
  if (options.sourceUnit !== undefined) {
    sx = sy = MM_PER_UNIT[options.sourceUnit];
    scale = `1 user unit = 1 ${options.sourceUnit} (sourceUnit)`;
  } else if (vb !== null && (widthMm !== null || heightMm !== null)) {
    const fromWidth = widthMm === null ? null : widthMm / vb[2];
    const fromHeight = heightMm === null ? null : heightMm / vb[3];
    const aspect = (attr(root, 'preserveAspectRatio') ?? '').trim();
    const uniform = aspect.includes('slice')
      ? Math.max(fromWidth ?? 0, fromHeight ?? 0)
      : Math.min(fromWidth ?? Infinity, fromHeight ?? Infinity);
    [sx, sy] = aspect.startsWith('none') ? [fromWidth ?? uniform, fromHeight ?? uniform] : [uniform, uniform];
    scale = `viewBox ${vb.join(' ')} fitted to ${widthMm?.toFixed(3) ?? 'auto'} x ${heightMm?.toFixed(3) ?? 'auto'} mm`;
  }
  const top = vb !== null ? vb[1] + vb[3] : heightMm !== null ? heightMm / PX_MM : 0;
  const perUnit = 1 / MM_PER_UNIT[options.documentUnit];
  const x0 = vb === null ? 0 : vb[0];
  return { matrix: [sx * perUnit, 0, 0, -sy * perUnit, -sx * perUnit * x0, sy * perUnit * top], scale };
}

interface State {
  readonly items: SceneItem[];
  readonly skipped: Map<string, number>;
  readonly byId: Map<string, XmlElement>;
  readonly layersFromGroups: boolean;
  commandBudget: number;
  samplePoints: number;
  visits: number;
  failure: { code: SceneFailureCode; message: string } | null;
}

interface Scope {
  readonly matrix: Matrix;
  readonly layer: string | null;
  readonly paint: Paint;
  readonly useDepth: number;
  readonly depth: number;
}

const note = (state: State, label: string): void => void state.skipped.set(label, (state.skipped.get(label) ?? 0) + 1);

const NOT_DRAWN = new Set([
  'defs',
  'clipPath',
  'mask',
  'symbol',
  'pattern',
  'marker',
  'linearGradient',
  'radialGradient',
  'filter',
  'style',
  'title',
  'desc',
  'metadata',
  'script',
]);
const UNSUPPORTED = new Set(['text', 'image', 'foreignObject', 'switch']);

const SAMPLE_COST = { line: 1, bezier: 16, arc: 32, ellipse: 16 } as const;

function primitiveFinite(primitive: Primitive): boolean {
  switch (primitive.kind) {
    case 'line':
      return finite(...primitive.start, ...primitive.end);
    case 'rectangle':
      return finite(...primitive.corner, primitive.width, primitive.height);
    case 'circle':
      return finite(...primitive.center, primitive.radius);
    case 'ellipse':
      return finite(...primitive.center, primitive.radiusX, primitive.radiusY);
    case 'polyline':
      return primitive.points.every((point) => finite(...point));
    case 'chains':
      return primitive.chains.every((chain) => chain.curves.every((piece) => piece.points.every((point) => finite(...point))));
  }
}

function add(state: State, scope: Scope, el: XmlElement, primitive: Primitive | null): void {
  if (primitive === null) return note(state, 'shape with unreadable geometry');
  if (!primitiveFinite(primitive)) return note(state, 'shape with non-finite geometry');
  if (primitive.kind === 'chains') {
    state.samplePoints += primitive.chains.reduce(
      (sum, chain) => sum + chain.curves.reduce((n, piece) => n + SAMPLE_COST[piece.type], 0),
      0,
    );
    if (state.samplePoints > SVG_LIMITS.maxSamplePoints) {
      state.failure = { code: 'SVG_IMPORT_TOO_COMPLEX', message: `the curves need more than ${SVG_LIMITS.maxSamplePoints} sample points` };
      return;
    }
  }
  if (state.items.length >= SVG_LIMITS.maxEntities) {
    state.failure = { code: 'SVG_IMPORT_TOO_MANY_ENTITIES', message: `more than ${SVG_LIMITS.maxEntities} shapes` };
    return;
  }
  const id = attr(el, 'id')?.trim();
  state.items.push({
    primitive,
    layer: scope.layer,
    color: scope.paint.color,
    name: id === undefined || id === '' ? undefined : id.slice(0, 80),
  });
}

/** The user-unit numbers of `names` (absent = 0); null when one is malformed. */
function numbersOf(el: XmlElement, names: readonly string[]): number[] | null {
  const values = names.map((name) => userNumber(attr(el, name)));
  return values.every((value): value is number => value !== null) ? values : null;
}

const finite = (...values: number[]): boolean => values.every(Number.isFinite);
const pointOf = (m: Matrix, x: number, y: number): Vec2 => apply(m, [x, y]);

function lineShape(el: XmlElement, m: Matrix): Primitive | null {
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = numbersOf(el, ['x1', 'y1', 'x2', 'y2']) ?? [NaN];
  if (!finite(x1, y1, x2, y2)) return null;
  const [start, end] = [pointOf(m, x1, y1), pointOf(m, x2, y2)];
  return finite(...start, ...end) && Math.hypot(end[0] - start[0], end[1] - start[1]) > 1e-9 ? { kind: 'line', start, end } : null;
}

function pointsShape(el: XmlElement, m: Matrix, closed: boolean): Primitive | null {
  const numbers = parseNumberList(attr(el, 'points') ?? '');
  if (numbers === null) return null;
  const points: Vec2[] = [];
  for (let i = 0; i + 1 < numbers.length; i += 2) points.push(pointOf(m, numbers[i] as number, numbers[i + 1] as number));
  const last = points[points.length - 1];
  const first = points[0];
  if (closed && first !== undefined && last !== undefined && points.length > 1 && first[0] === last[0] && first[1] === last[1])
    points.pop();
  return points.length >= (closed ? 3 : 2) && points.every((p) => finite(...p)) ? { kind: 'polyline', points, closed } : null;
}

const roundedRect = (x: number, y: number, w: number, h: number, rx: number, ry: number): Subpath => ({
  start: [x + rx, y],
  closed: true,
  segments: [
    { type: 'line', to: [x + w - rx, y] },
    { type: 'arc', rx, ry, rotation: 0, large: false, sweep: true, to: [x + w, y + ry] },
    { type: 'line', to: [x + w, y + h - ry] },
    { type: 'arc', rx, ry, rotation: 0, large: false, sweep: true, to: [x + w - rx, y + h] },
    { type: 'line', to: [x + rx, y + h] },
    { type: 'arc', rx, ry, rotation: 0, large: false, sweep: true, to: [x, y + h - ry] },
    { type: 'line', to: [x, y + ry] },
    { type: 'arc', rx, ry, rotation: 0, large: false, sweep: true, to: [x + rx, y] },
  ],
});

function chainsOf(subpaths: readonly Subpath[], m: Matrix, evenOdd = false): Primitive | null {
  const chains = subpaths.map((sub) => subpathChain(sub, m)).filter((chain): chain is Chain => chain !== null);
  return chains.length > 0 ? { kind: 'chains', chains, evenOdd } : null;
}

function rectShape(el: XmlElement, m: Matrix): Primitive | null {
  const [x = 0, y = 0, w = 0, h = 0] = numbersOf(el, ['x', 'y', 'width', 'height']) ?? [NaN];
  if (!finite(x, y, w, h) || !(w > 0) || !(h > 0)) return null;
  const [rxRaw, ryRaw] = [userNumber(attr(el, 'rx')), userNumber(attr(el, 'ry'))];
  const [rxGiven, ryGiven] = [attr(el, 'rx') !== undefined, attr(el, 'ry') !== undefined];
  const base = Math.max(rxRaw ?? 0, 0) || Math.max(ryRaw ?? 0, 0);
  const rx = Math.min(rxGiven ? Math.max(rxRaw ?? 0, 0) : base, w / 2);
  const ry = Math.min(ryGiven ? Math.max(ryRaw ?? 0, 0) : base, h / 2);
  if (rx > 0 && ry > 0) return chainsOf([roundedRect(x, y, w, h, rx, ry)], m);
  const aligned = isAxisAligned(m);
  const [p, q] = [pointOf(m, x, y), pointOf(m, x + w, y + h)];
  if (aligned !== null)
    return {
      kind: 'rectangle',
      corner: [Math.min(p[0], q[0]), Math.min(p[1], q[1])],
      width: Math.abs(q[0] - p[0]),
      height: Math.abs(q[1] - p[1]),
    };
  const points = [pointOf(m, x, y), pointOf(m, x + w, y), pointOf(m, x + w, y + h), pointOf(m, x, y + h)];
  return { kind: 'polyline', points, closed: true };
}

function ellipseShape(el: XmlElement, m: Matrix, isCircle: boolean): Primitive | null {
  const [cx, cy] = [userNumber(attr(el, 'cx')), userNumber(attr(el, 'cy'))];
  const [rx, ry] = isCircle
    ? [userNumber(attr(el, 'r')), userNumber(attr(el, 'r'))]
    : [userNumber(attr(el, 'rx')), userNumber(attr(el, 'ry'))];
  if (cx === null || cy === null || rx === null || ry === null || !(rx > 0) || !(ry > 0)) return null;
  const center = pointOf(m, cx, cy);
  if (Math.abs(rx - ry) <= 1e-12 * rx && isSimilarity(m)) return { kind: 'circle', center, radius: rx * Math.hypot(m[0], m[1]) };
  const aligned = isAxisAligned(m);
  if (aligned === 'straight') return { kind: 'ellipse', center, radiusX: Math.abs(m[0]) * rx, radiusY: Math.abs(m[3]) * ry };
  if (aligned === 'swapped') return { kind: 'ellipse', center, radiusX: Math.abs(m[2]) * ry, radiusY: Math.abs(m[1]) * rx };
  const half: Subpath = {
    start: [cx + rx, cy],
    closed: true,
    segments: [
      { type: 'arc', rx, ry, rotation: 0, large: false, sweep: true, to: [cx - rx, cy] },
      { type: 'arc', rx, ry, rotation: 0, large: false, sweep: true, to: [cx + rx, cy] },
    ],
  };
  return chainsOf([half], m);
}

function pathShape(el: XmlElement, m: Matrix, state: State, evenOdd: boolean): Primitive | null {
  const parsed = parsePathData(attr(el, 'd') ?? '', state.commandBudget);
  state.commandBudget -= parsed.commands;
  if (state.commandBudget < 0) {
    state.failure = {
      code: 'SVG_IMPORT_TOO_MANY_PATH_COMMANDS',
      message: `more than ${SVG_LIMITS.maxPathCommands} path commands in total`,
    };
    return null;
  }
  if (parsed.error !== null) note(state, 'path with malformed data (valid part kept)');
  return chainsOf(parsed.subpaths, m, evenOdd);
}

function shapeOf(el: XmlElement, m: Matrix, state: State, evenOdd: boolean): Primitive | null | undefined {
  switch (el.local) {
    case 'path':
      return pathShape(el, m, state, evenOdd);
    case 'line':
      return lineShape(el, m);
    case 'polyline':
      return pointsShape(el, m, false);
    case 'polygon':
      return pointsShape(el, m, true);
    case 'rect':
      return rectShape(el, m);
    case 'circle':
      return ellipseShape(el, m, true);
    case 'ellipse':
      return ellipseShape(el, m, false);
    default:
      return undefined;
  }
}

const hidden = (el: XmlElement): boolean => property(el, 'display')?.trim() === 'none';

function resolveUse(el: XmlElement, scope: Scope, state: State): { target: XmlElement; matrix: Matrix } | null {
  const href = attrLocal(el, 'href')?.trim();
  const target = href !== undefined && href.startsWith('#') ? state.byId.get(href.slice(1)) : undefined;
  const [x, y] = [userNumber(attr(el, 'x')), userNumber(attr(el, 'y'))];
  if (
    target === undefined ||
    x === null ||
    y === null ||
    scope.useDepth >= SVG_LIMITS.maxUseDepth ||
    NOT_DRAWN.has(target.local) ||
    target.local === 'svg'
  ) {
    note(state, '<use> (unresolvable or too deep)');
    return null;
  }
  return { target, matrix: multiply(scope.matrix, [1, 0, 0, 1, x, y]) };
}

function walk(el: XmlElement, parent: Scope, state: State): void {
  state.visits += 1;
  if (state.visits > SVG_LIMITS.maxVisits) {
    state.failure ??= {
      code: 'SVG_IMPORT_TOO_MANY_ELEMENTS',
      message: `more than ${SVG_LIMITS.maxVisits} elements visited (expanded <use>)`,
    };
    return;
  }
  if (state.failure !== null || NOT_DRAWN.has(el.local)) return;
  if (UNSUPPORTED.has(el.local)) return note(state, el.local);
  if (hidden(el)) return;
  const own = parseTransform(attr(el, 'transform') ?? '');
  if (own === null) return note(state, `${el.local} with a malformed transform`);
  const scope: Scope = {
    ...parent,
    matrix: multiply(parent.matrix, own),
    paint: paintOf(parent.paint, (name) => property(el, name)),
    depth: parent.depth + 1,
  };
  if (el.local === 'svg' && parent.depth > 0) note(state, 'nested <svg> viewport (ignored)');
  if (el.local === 'g' || el.local === 'a' || el.local === 'svg') {
    for (const child of el.children) if (child.type === 'element') walk(child, childScope(el, child, scope, state), state);
    return;
  }
  if (el.local === 'use') {
    const resolved = resolveUse(el, scope, state);
    if (resolved !== null) walk(resolved.target, { ...scope, matrix: resolved.matrix, useDepth: scope.useDepth + 1 }, state);
    return;
  }
  if (attr(el, 'clip-path') !== undefined) note(state, 'clip-path (shape imported unclipped)');
  const shape = shapeOf(el, scope.matrix, state, scope.paint.fillRule === 'evenodd');
  if (shape === undefined) return note(state, `<${el.local}>`);
  add(state, scope, el, shape);
}

/** The scope of `child` inside `group`: a top-level `<g id>` starts a layer when layers are requested. */
function childScope(group: XmlElement, child: XmlElement, scope: Scope, state: State): Scope {
  if (!state.layersFromGroups || scope.depth !== 1 || group.local !== 'svg' || child.local !== 'g') return scope;
  const label = (attr(child, 'inkscape:label') ?? attr(child, 'id') ?? '').trim();
  return label === '' ? scope : { ...scope, layer: label.slice(0, 80) };
}

function indexIds(root: XmlElement): Map<string, XmlElement> {
  const byId = new Map<string, XmlElement>();
  const stack: XmlElement[] = [root];
  while (stack.length > 0) {
    const el = stack.pop() as XmlElement;
    const id = attr(el, 'id');
    if (id !== undefined && !byId.has(id)) byId.set(id, el);
    for (const child of el.children) if (child.type === 'element') stack.push(child);
  }
  return byId;
}

const xmlFailure = (error: XmlError): SceneResult => ({
  ok: false,
  code: XML_FAILURES[error.code] ?? 'SVG_IMPORT_MALFORMED_XML',
  message: `${error.code} at line ${error.line}, column ${error.column}: ${error.message}`,
});

/**
 * Reads SVG text into shapes.
 * @failure XML error / over a limit / root is not <svg> -> `ok: false` with an SVG_IMPORT_* code
 */
export function readSvgScene(text: string, options: SceneOptions): SceneResult {
  const parsed = readXml(text, {
    maxChars: SVG_LIMITS.maxChars,
    maxDepth: SVG_LIMITS.maxDepth,
    maxElements: SVG_LIMITS.maxElements,
    maxAttributeChars: SVG_LIMITS.maxChars,
  });
  if (!parsed.ok) return xmlFailure(parsed.error);
  if (parsed.root.local !== 'svg')
    return { ok: false, code: 'SVG_IMPORT_NOT_SVG', message: `the root element is <${parsed.root.name}>, not <svg>` };
  const { matrix, scale } = viewportMatrix(parsed.root, options);
  const state: State = {
    items: [],
    skipped: new Map(),
    byId: indexIds(parsed.root),
    layersFromGroups: options.layersFromGroups,
    commandBudget: SVG_LIMITS.maxPathCommands,
    samplePoints: 0,
    visits: 0,
    failure: null,
  };
  walk(
    parsed.root,
    { matrix, layer: null, paint: { stroke: undefined, fill: undefined, fillRule: undefined, color: null }, useDepth: 0, depth: 0 },
    state,
  );
  return state.failure === null ? { ok: true, items: state.items, skipped: state.skipped, scale } : { ok: false, ...state.failure };
}
