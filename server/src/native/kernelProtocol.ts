/**
 * Wire vocabulary of the native `llull-kernel` sidecar (RS-1; Rust side: solver/bins/llull-kernel/src/session.rs). One JSON object per
 * line both ways: request `{ id, op, args }`, reply `{ id, result, error? }`. Ops and argument shapes are the `KernelOps` worker protocol
 * (`kernelWorkerProtocol.ts`) with three rewrites made here: `evaluate` takes a handle `{ key, recipe }` instead of a bare recipe (the
 * sidecar caches by the host's recipe key), `exportStepAssembly` takes `{ parts, occurrences }` with parts by index (JSON has no object
 * identity), and `tessellate` answers base64 little-endian arrays (decoded by `decodeMesh`).
 * @invariant pure: no process, no I/O
 */

import type { CurveSegment } from '@core/model/curve';
import type { Entity, MeshData, ShapeRecipe, Vec2, Vec3 } from '@core/model/types';
import type { StepAssemblyPart, StepOccurrence } from '@core/geometry/kernel';
import type { ExchangeWriteRequest } from '@core/geometry/kernelExchange';
import { createEmptyDocument } from '@core/model/types';
import { entityTrianglePositions } from '@core/geometry/entityTriangles';
import { orientOutward } from '@core/geometry/meshVolume';
import { affineWorld } from '@core/geometry/deform/laws';
import { recipeKey } from '@core/geometry/shapeRecipe';
import { clearTangentContact } from '@core/geometry/tangentGuard';
import { nativeLeaf, type WireOptions } from './kernelLeaves';
import { sheetSolidOf } from './kernelSheets';

/** The sidecar does not implement the op or recipe node: the call returns this error (the command reports a kernel failure). */
const NATIVE_UNSUPPORTED = 'NATIVE_UNSUPPORTED';
/** The sidecar process died or could not be reached during a call. */
export const NATIVE_DIED = 'NATIVE_DIED';

export interface NativeReply {
  readonly id: number;
  readonly result: unknown;
  readonly error?: string;
}

/** What the sidecar answers to `info`. */
export interface NativeInfo {
  readonly occtVersion: string;
  readonly build: string;
  readonly capabilities: readonly string[];
  readonly ops: readonly string[];
}

/** One request line; `deadlineMs` (ASC TR-ASC-04) is how long the sidecar lets the op run before it answers `KRN_TIMEOUT` and stays alive. */
export function encodeRequest(id: number, op: string, args: readonly unknown[], deadlineMs?: number): string {
  return `${JSON.stringify({ id, op, args, ...(deadlineMs === undefined ? {} : { deadlineMs }) })}\n`;
}

/** The cancel message of the host channel for request `id`: that request, if it is the running one, stops at its next progress poll with `KRN_TIMEOUT`; any other id is ignored. */
export function cancelLine(id: number): string {
  return `${JSON.stringify({ cancel: id })}\n`;
}

/** A reply line, or null for anything else on stdout (a stray library print must not break the session). */
export function parseReplyLine(line: string): NativeReply | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || !('id' in value) || !('result' in value)) return null;
  const { id, result, error } = value as { id: unknown; result: unknown; error?: unknown };
  if (typeof id !== 'number') return null;
  return typeof error === 'string' ? { id, result, error } : { id, result };
}

/**
 * The error of a reply the sidecar could not tie to a request (`id: null`: the request line was unreadable, e.g. a recipe nested past the
 * JSON parser depth limit), else null. The sidecar answers in request order, so it belongs to the oldest pending request.
 */
export function parseUnmatchedError(line: string): string | null {
  try {
    const value: unknown = JSON.parse(line);
    if (typeof value !== 'object' || value === null) return null;
    const { id, error } = value as { id?: unknown; error?: unknown };
    return id === null && typeof error === 'string' ? error : null;
  } catch {
    return null;
  }
}

export function isUnsupported(error: string | undefined): boolean {
  return error?.startsWith(NATIVE_UNSUPPORTED) === true;
}

export function parseNativeInfo(value: unknown): NativeInfo | null {
  if (typeof value !== 'object' || value === null) return null;
  const { occtVersion, build, capabilities, ops } = value as Record<string, unknown>;
  const strings = (list: unknown): list is string[] => Array.isArray(list) && list.every((item) => typeof item === 'string');
  if (typeof occtVersion !== 'string' || typeof build !== 'string' || !strings(capabilities) || !strings(ops)) return null;
  return { occtVersion, build, capabilities, ops };
}

/** `tessellate` reply -> MeshData (plain arrays, the `MeshData` shape); other values pass through (null stays null). */
export function decodeMesh(result: unknown): MeshData | null {
  if (typeof result !== 'object' || result === null) return null;
  const { encoding, positions, indices } = result as Record<string, unknown>;
  if (encoding !== 'base64-le' || typeof positions !== 'string' || typeof indices !== 'string') return null;
  const read = <T extends Float64Array | Uint32Array>(text: string, View: new (buffer: ArrayBuffer) => T, size: number): number[] => {
    const bytes = Buffer.from(text, 'base64');
    if (bytes.length % size !== 0) throw new Error('native mesh: truncated array');
    const copy = new ArrayBuffer(bytes.length);
    new Uint8Array(copy).set(bytes);
    return Array.from(new View(copy));
  };
  return { positions: read(positions, Float64Array, 8), indices: read(indices, Uint32Array, 4) };
}

const NO_COMPONENTS = createEmptyDocument();

/**
 * Pyramids are sewn from their triangles (core `entityTrianglePositions`): the host sends those triangles. Curved
 * profiles, lofts, sweeps and subdivision solids carry their host-computed geometry (`nativeLeaf`).
 */
function asNativeLeaf(entity: Entity, wire: WireOptions): Entity {
  if (entity.kind !== 'pyramid') return nativeLeaf(entity, wire);
  const positions = entityTrianglePositions(entity, NO_COMPONENTS);
  const { id, layerId, color } = entity;
  return {
    id,
    kind: 'mesh',
    layerId,
    color,
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    mesh: { positions, indices: orientOutward(positions, []) },
  };
}

/** Boolean pre-flight (core `clearTangentContact`): a sphere tangent to a box face is shrunk by a hair. */
function untangle(a: ShapeRecipe, b: ShapeRecipe): [ShapeRecipe, ShapeRecipe] {
  if (a.op !== 'solid' || b.op !== 'solid') return [a, b];
  const [entityA, entityB] = clearTangentContact(a.entity, b.entity);
  return [entityA === a.entity ? a : { op: 'solid', entity: entityA }, entityB === b.entity ? b : { op: 'solid', entity: entityB }];
}

type FeatureRecipe = Extract<ShapeRecipe, { op: 'feature' }>;

/**
 * A `feature` node lowered by the host (`kernelFeatures.ts`): the lowered compound `tool` (null = the lowering refused the node), its
 * boolean `mode`, and the inputs of the native BRepFeat cut tried first.
 */
export interface FeatureLowering {
  readonly tool: ShapeRecipe | null;
  readonly mode: 'subtract' | 'union';
  readonly holes?: { readonly profiles: readonly number[][]; readonly origins: readonly Vec3[]; readonly normal: Vec3 };
  readonly pocket?: {
    readonly chain: readonly number[];
    readonly origin: Vec3;
    readonly normal: Vec3;
    readonly probes: readonly number[];
    readonly length: number;
  };
  /** Pocket floor fillet: the floor-edge selection inputs of core `floorEdgeIndices` (frame, floor depth, outline / island curves, frame-local). */
  readonly floorFillet?: {
    readonly radius: number;
    readonly floorDepth: number;
    readonly origin: Vec3;
    readonly normal: Vec3;
    readonly xDir: Vec3;
    readonly outlines: readonly (readonly CurveSegment<Vec2>[])[];
  };
}

/** Wire-only recipe node: a general affine map p -> M p + t (matrix by rows), what the sidecar builds a lowered affine `deform` node with. */
interface GTransformWire {
  readonly op: 'gtransform';
  readonly source: ShapeRecipe;
  readonly matrix: number[];
  readonly translation: number[];
}

/** The one place a wire-only node travels in the `ShapeRecipe` position of the request tree (the sidecar, not core, reads it). */
function wireNode(node: GTransformWire): ShapeRecipe {
  return node as unknown as ShapeRecipe;
}

export type FeatureLowerings = ReadonlyMap<FeatureRecipe, FeatureLowering>;

const NO_LOWERINGS: FeatureLowerings = new Map();

/**
 * The recipe the sidecar builds: the B-rep inputs the host derives from `recipe` (core helpers + `kernelLeaves.ts` / `kernelFeatures.ts`). A `feature` node with an entry in
 * `features` becomes a `featureCut` node; one without stays a `feature` node, which the sidecar answers NATIVE_UNSUPPORTED.
 */
export function nativeRecipe(recipe: ShapeRecipe, features: FeatureLowerings = NO_LOWERINGS, wire: WireOptions = {}): ShapeRecipe {
  const child = (node: ShapeRecipe): ShapeRecipe => nativeRecipe(node, features, wire);
  switch (recipe.op) {
    case 'solid': {
      const sheet = sheetSolidOf(recipe.entity, wire);
      if (sheet !== null) return sheet;
      const entity = asNativeLeaf(recipe.entity, wire);
      return entity === recipe.entity ? recipe : { op: 'solid', entity };
    }
    case 'boolean': {
      const [a, b] = untangle(recipe.a, recipe.b);
      return { ...recipe, a: child(a), b: child(b) };
    }
    case 'blend':
      return { ...recipe, sources: recipe.sources.map(child) };
    case 'brep':
    case 'faceSlab':
    case 'sheetSolid':
      return recipe;
    case 'deform': {
      // an affine law is one GTransform; every other law stays a deform node, which the sidecar answers NATIVE_UNSUPPORTED (exact warp: later milestone)
      const map = affineWorld(recipe);
      if (map === null) return { ...recipe, source: child(recipe.source) };
      return wireNode({ op: 'gtransform', source: child(recipe.source), matrix: map.matrix.flat(), translation: [...map.translation] });
    }
    case 'feature': {
      const lowering = features.get(recipe);
      if (lowering === undefined) return { ...recipe, source: child(recipe.source) };
      const cut = {
        ...lowering,
        op: 'featureCut',
        source: child(recipe.source),
        tool: lowering.tool === null ? null : child(lowering.tool),
      };
      return cut as unknown as ShapeRecipe;
    }
    default:
      return { ...recipe, source: child(recipe.source) };
  }
}

interface WireHandle {
  readonly key: string;
  readonly recipe?: ShapeRecipe;
}

function nativeHandle(handle: unknown, features: FeatureLowerings, wire: WireOptions): unknown {
  if (typeof handle !== 'object' || handle === null || !('key' in handle)) return handle;
  const { key, recipe } = handle as WireHandle;
  return recipe === undefined ? { key } : { key, recipe: nativeRecipe(recipe, features, wire) };
}

/** Ops whose first argument is a shape handle (every `faceQuery.<method>` too). */
const FIRST_ARG_SHAPE_OPS: ReadonlySet<string> = new Set(['tessellate', 'massProperties', 'shapeBounds', 'analyze', 'topology']);

export function takesShapeFirst(op: string): boolean {
  return FIRST_ARG_SHAPE_OPS.has(op) || op.startsWith('faceQuery.');
}

interface WireUse {
  readonly part: number;
  readonly position: Vec3;
  readonly rotation: Vec3;
}

/** `exportStepAssembly` on the wire: part objects become indices, so a part shared by several occurrences stays one product. */
interface WireAssembly {
  readonly parts: { readonly shapes: readonly unknown[]; readonly children: readonly WireUse[] }[];
  readonly occurrences: readonly WireUse[];
}

function wireAssembly(occurrences: readonly StepOccurrence<unknown>[], features: FeatureLowerings, wire: WireOptions): WireAssembly {
  const parts: WireAssembly['parts'][number][] = [];
  const indexOf = new Map<StepAssemblyPart<unknown>, number>();
  const placedUse = ({ part, position, rotation }: StepOccurrence<unknown>): WireUse => ({ part: partIndex(part), position, rotation });
  function partIndex(part: StepAssemblyPart<unknown>): number {
    const known = indexOf.get(part);
    if (known !== undefined) return known;
    const index = parts.length;
    indexOf.set(part, index);
    const children: WireUse[] = [];
    parts.push({ shapes: part.shapes.map((handle) => nativeHandle(handle, features, wire)), children });
    for (const child of part.children ?? []) children.push(placedUse(child));
    return index;
  }
  return { occurrences: occurrences.map(placedUse), parts };
}

/** `writeExchange` on the wire: every solid's shape handle is rewritten like any other handle. */
function wireExchange(request: ExchangeWriteRequest, features: FeatureLowerings, wire: WireOptions): unknown {
  const products = request.products.map((product) => ({
    ...product,
    solids: product.solids.map((solid) => ({ ...solid, shape: nativeHandle(solid.shape, features, wire) })),
  }));
  return { ...request, products };
}

/** Arguments of a `KernelOps` request rewritten for the sidecar (see the module comment); `features` lowers its feature nodes. */
export function nativeArgs(
  op: string,
  args: readonly unknown[],
  features: FeatureLowerings = NO_LOWERINGS,
  wire: WireOptions = {},
): readonly unknown[] {
  if (op === 'evaluate' || op === 'blendReport' || op === 'deformReport' || op === 'booleanReport') {
    const recipe = args[0] as ShapeRecipe;
    return [{ key: recipeKey(recipe), recipe: nativeRecipe(recipe, features, wire) }];
  }
  const handle = (value: unknown): unknown => nativeHandle(value, features, wire);
  if (takesShapeFirst(op)) return [handle(args[0]), ...args.slice(1)];
  if (op === 'checkPairs' && typeof args[0] === 'object' && args[0] !== null) {
    const request = args[0] as { readonly shapes?: unknown };
    return [{ ...request, shapes: Array.isArray(request.shapes) ? request.shapes.map(handle) : request.shapes }];
  }
  if (op === 'distance') return [handle(args[0]), handle(args[1]), ...args.slice(2)];
  if (op === 'exportStep' && Array.isArray(args[0])) return [args[0].map(handle)];
  if (op === 'exportStepAssembly' && Array.isArray(args[0])) return [wireAssembly(args[0] as StepOccurrence<unknown>[], features, wire)];
  if (op === 'writeExchange' && typeof args[0] === 'object' && args[0] !== null)
    return [wireExchange(args[0] as ExchangeWriteRequest, features, wire)];
  return args;
}
