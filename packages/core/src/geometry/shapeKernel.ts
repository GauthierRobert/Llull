/**
 * Recipe evaluator shared by every concrete kernel: a kernel implements `KernelOps<S>` on its own native shape type `S` (an OCC
 * TopoDS_Shape, a Manifold solid) and `kernelFromOps` turns it into a `GeometryKernel` that walks recipes, caches native shapes by
 * `recipeKey` (so an unchanged prefix of the feature tree is never rebuilt) and hands out opaque `ShapeHandle`s.
 * @invariant a handle carries its recipe: an evicted (or restarted-kernel) shape is rebuilt on use
 * @invariant a native shape is released exactly once, never while a call still reads it: eviction is deferred to the end of the outermost
 *   call (the cache may exceed `capacity` by that call's nodes)
 * @invariant the cache grows to hold the leaves of a `many`-tool boolean (2 * many + 16, many <= MAX_BOOLEAN_TOOLS), so a list of more tools than
 *   `capacity` evaluates each leaf once, also when re-evaluated
 * @invariant a cached failure (null) is dropped as soon as the native module reports degradation (`failureEpoch` grows), so a spurious null
 *   is retried instead of sticking
 * @failure an op returning null or throwing -> that recipe (and every recipe built on it) is null
 */

import type { BooleanOp, EdgeRadius, Entity, MeshData, ShapeRecipe, Vec3 } from '../model/types';
import type { FaceOpParams } from '../model/faceOps';
import type { DeformLawKind } from '../model/deform';
import type {
  GeometryKernel,
  ShapeAnalysis,
  ShapeDistance,
  ShapeHandle,
  ShapeTopology,
  StepAssemblyPart,
  StepOccurrence,
  TessellationOptions,
} from './kernel';
import type { ExactMassProperties, FaceQueryPort, ImportShapesOptions, ImportShapesResult, KernelInfo } from './kernelPorts';
import { MAX_BOOLEAN_TOOLS, recipeKey } from './shapeRecipe';
import { faceOpParamsOf } from './faceOpRecipe';
import { embossParamsOf } from './embossRecipe';
import type { EmbossParams } from '../model/wrap';
import { lowerFeature, needsReach, throughReach } from './featureLowering';
import { floorEdgeIndices } from './featureFillet';
import { errorMessage } from '../lib/errorMessage';
import { sha256Hex } from '../lib/sha256';
import { LruCache } from '../lib/lruCache';

/** `FaceQueryPort` over native shapes: every method takes the native shape where the port takes a handle. */
export type FaceQueryOps<S> = {
  [K in keyof FaceQueryPort]: NonNullable<FaceQueryPort[K]> extends (shape: ShapeHandle, ...rest: infer R) => infer T
    ? (shape: S, ...rest: R) => T
    : never;
};

/**
 * Native operations of a concrete kernel. Each returns a NEW native shape (never one of its inputs: the cache owns and releases every
 * returned native exactly once).
 */
export interface KernelOps<S> {
  /** Kernel name exposed as `GeometryKernel.name`. */
  readonly name?: string;
  /** Recipe ops this kernel cannot perform at all (a capability gap, not a refusal of one input). */
  readonly unsupported?: ReadonlySet<ShapeRecipe['op']>;
  /** Face draft / push-pull / split (SC-F1); absent = `faceOp` nodes are unsupported. */
  readonly faceOp?: (source: S, params: FaceOpParams) => S | null;
  /** Emboss / deboss / scribe of (u, v) regions on a plane, cylinder or cone face (03 WRP); absent = `emboss` nodes are unsupported. */
  readonly emboss?: (source: S, params: EmbossParams) => S | null;
  /** Space deformation (01 DEF): the shape moved by `node`'s law; absent = `deform` nodes are unsupported. Null when this kernel cannot build that law. */
  readonly deform?: (source: S, node: Extract<ShapeRecipe, { op: 'deform' }>) => S | null;
  /** Law kinds `deform` builds exactly (absent: every kind). */
  readonly deformLaws?: ReadonlySet<DeformLawKind>;
  /** Grows whenever the native module may have been left degraded (cached failures are then retried). */
  failureEpoch?(): number;
  solid(entity: Entity): S | null;
  boolean(op: BooleanOp, a: S, b: S): S | null;
  /**
   * Optional NATIVE form of a `feature` node (07 FTR M7): the cut result of a hole / pocket on `source` (before any floor fillet), or null when
   * this node needs the lowering to booleans. `reach` = the source's extent below the face plane (through-all / through depth).
   */
  feature?(source: S, node: Extract<ShapeRecipe, { op: 'feature' }>, reach: number): S | null;
  /** Optional rewrite of a boolean's operand recipes before they are built (degenerate-contact guards). */
  prepareBoolean?(a: ShapeRecipe, b: ShapeRecipe): [ShapeRecipe, ShapeRecipe];
  /** `edges`: 0-based unique-edge indices ([] = all); `radiusEnd` varies the radius along each edge. */
  fillet(shape: S, edges: readonly number[], radius: number, radiusEnd?: number): S | null;
  /** Optional per-edge radius laws (`edges[i]` rounded with `laws[i]`) in one builder; absent = only uniform laws can be built (via `fillet`). */
  filletEach?(shape: S, edges: readonly number[], laws: readonly EdgeRadius[]): S | null;
  /** Union of `shapes` with the new intersection (joint) edges filleted by `radius`. */
  blend(shapes: readonly S[], radius: number): S | null;
  chamfer(shape: S, edges: readonly number[], distance: number): S | null;
  /** `openNear`: points, each removing the face of `shape` nearest to it (an open pocket); absent/empty = a sealed cavity. */
  shell(shape: S, thickness: number, openNear?: readonly Vec3[]): S | null;
  place(shape: S, position: Vec3, rotation: Vec3): S | null;
  scale(shape: S, factor: number): S | null;
  /** Display mesh without `options`; with them, the mesh at those absolute deflections (a kernel that cannot honour them leaves `honoursTessellationOptions` false). */
  tessellate(shape: S, options?: TessellationOptions): MeshData | null;
  /** True when `tessellate` honours its `options`. */
  readonly honoursTessellationOptions?: boolean;
  topology(shape: S): ShapeTopology | null;
  exportStep(shapes: readonly S[]): string | null;
  /** Optional assembly STEP writer; a kernel without it leaves `GeometryKernel.exportStepAssembly` undefined. */
  exportStepAssembly?(occurrences: readonly StepOccurrence<S>[]): string | null;
  /** Optional validity / lump report; a kernel without it leaves `GeometryKernel.analyze` undefined. */
  analyze?(shape: S): ShapeAnalysis | null;
  /** Optional exact mass properties at unit density; a kernel without it leaves `GeometryKernel.massProperties` undefined. */
  massProperties?(shape: S): ExactMassProperties | null;
  /** Optional tight box of the shape as placed; a kernel without it leaves `GeometryKernel.shapeBounds` undefined. */
  shapeBounds?(shape: S): { readonly min: Vec3; readonly max: Vec3 } | null;
  /** Optional minimum distance (searched up to `maxDistance`); a kernel without it leaves `GeometryKernel.distance` undefined. */
  distance?(a: S, b: S, maxDistance: number): ShapeDistance | null;
  /** Optional face-level queries (01 §5.9); a kernel without it leaves `GeometryKernel.faceQuery` undefined. */
  readonly faceQuery?: FaceQueryOps<S>;
  release(shape: S): void;
  /** Shape of the loaded blob `sha256` (`loadBlob`); absent = `brep` leaves are unsupported. */
  brep?(sha256: string): S | null;
  /** Keep the B-rep text of blob `sha256` (idempotent) so `brep(sha256)` can build, and rebuild after a cache eviction. */
  loadBlob?(sha256: string, brep: string): void;
  /** Exact import of an exchange file (`GeometryKernel.importShapes`); the ops own the native reader, no recipe is involved. */
  importShapes?(format: 'step' | 'iges', text: string, options: ImportShapesOptions): ImportShapesResult | null;
  /** Kernel description (`GeometryKernel.info`). */
  info?(): KernelInfo;
}

/**
 * What a handle really is; only this module and kernel proxies (via the helpers below) see through it. `recipe` is absent on a key-only
 * handle (sent to a worker that probably still caches the shape).
 */
interface HandleBody {
  readonly key: string;
  readonly recipe?: ShapeRecipe;
}

const toHandle = (body: HandleBody): ShapeHandle => body as unknown as ShapeHandle;
/** Explicit meshes kept per shape (the latest ones): a fine mesh is megabytes, and a few tolerances cover the callers. */
const EXPLICIT_VARIANTS_PER_SHAPE = 3;

const bodyOf = (handle: ShapeHandle): HandleBody => handle as unknown as HandleBody;

/** Error message prefix of a key-only handle whose shape is no longer cached (resend with recipe). */
export const SHAPE_NOT_CACHED = 'shape not cached';

/** The handle without its recipe: cheap to send to a kernel that likely still caches the shape. */
export function keyOnlyHandle(handle: ShapeHandle): ShapeHandle {
  return toHandle({ key: bodyOf(handle).key });
}

/** The recipe key a handle stands for (the cache key of kernel proxies). */
export const handleKey = (handle: ShapeHandle): string => bodyOf(handle).key;

/** A full handle for `recipe` (proxies rebuild it locally from a key-only reply). */
export function handleOf(recipe: ShapeRecipe): ShapeHandle {
  return toHandle({ key: recipeKey(recipe), recipe });
}

export interface CachingKernel extends GeometryKernel {
  /** Native shapes currently cached (observability/tests). */
  cachedShapeCount(): number;
  /** Number of recipe nodes actually built by the native kernel (cache misses). */
  buildCount(): number;
  /** Release every cached native shape (kernel restart, tests). */
  clear(): void;
}

const lawsEqual = (a: EdgeRadius, b: EdgeRadius): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A fillet with a conic / curvature section or a second leg: only a kernel that builds profile blends can (the in-process ops cannot, so they refuse). */
const profiled = (recipe: { readonly profile?: { readonly type: string }; readonly radii?: readonly EdgeRadius[] }): boolean =>
  (recipe.profile !== undefined && recipe.profile.type !== 'circular') || (recipe.radii ?? []).some((law) => law.size2 !== undefined);

type RecipeOf<Op extends ShapeRecipe['op']> = Extract<ShapeRecipe, { op: Op }>;
type Child<S> = (r: ShapeRecipe) => S | null;

function buildBoolean<S>(ops: KernelOps<S>, recipe: RecipeOf<'boolean'>, child: Child<S>): S | null {
  const [left, right] = ops.prepareBoolean?.(recipe.a, recipe.b) ?? [recipe.a, recipe.b];
  const a = child(left);
  const b = a === null ? null : child(right);
  return a === null || b === null ? null : ops.boolean(recipe.boolean, a, b);
}

function buildEdgeBlend<S>(ops: KernelOps<S>, recipe: RecipeOf<'fillet' | 'chamfer'>, child: Child<S>): S | null {
  const source = child(recipe.source);
  if (source === null) return null;
  if (recipe.op === 'chamfer')
    return recipe.faces !== undefined || recipe.sizeEnd !== undefined ? null : ops.chamfer(source, recipe.edges, recipe.size);
  if (profiled(recipe)) return null;
  if (recipe.radii === undefined) return ops.fillet(source, recipe.edges, recipe.size, recipe.sizeEnd);
  const [first] = recipe.radii;
  const uniform = first !== undefined && recipe.radii.every((law) => lawsEqual(law, first));
  const plain = uniform && first.sizes === undefined && first.interpolation === undefined;
  if (plain) return ops.fillet(source, recipe.edges, first.size, first.sizeEnd);
  return ops.filletEach === undefined ? null : ops.filletEach(source, recipe.edges, recipe.radii);
}

function buildBlend<S>(ops: KernelOps<S>, recipe: RecipeOf<'blend'>, child: Child<S>): S | null {
  const shapes: S[] = [];
  for (const source of recipe.sources) {
    const shape = child(source);
    if (shape === null) return null;
    shapes.push(shape);
  }
  return recipe.joints === undefined ? ops.blend(shapes, recipe.radius) : null;
}

function buildFeature<S>(ops: KernelOps<S>, recipe: RecipeOf<'feature'>, child: Child<S>): S | null {
  const source = child(recipe.source);
  const mesh = source !== null && needsReach(recipe) ? ops.tessellate(source) : null;
  if (source === null || (needsReach(recipe) && mesh === null)) return null;
  const reach = mesh === null ? 0 : throughReach(mesh, recipe.frame);
  const lowered = lowerFeature(recipe, reach);
  if (lowered === null) return null;
  const epochBefore = ops.failureEpoch?.() ?? 0;
  const native = ops.feature?.(source, recipe, reach) ?? null;
  if (native === null && (ops.failureEpoch?.() ?? 0) !== epochBefore) return null;
  const tool = native === null ? child(lowered.tool) : null;
  if (native === null && tool === null) return null;
  const cut = native ?? (tool === null ? null : ops.boolean(lowered.mode, source, tool));
  const fillet = recipe.feature === 'pocket' ? recipe.pocket.floorFillet : 0;
  if (cut === null || fillet <= 0 || lowered.pocket === undefined) return cut;
  try {
    const topology = ops.topology(cut);
    const edges = topology === null ? [] : floorEdgeIndices(topology, lowered.pocket, recipe.frame);
    return edges.length === 0 ? null : ops.fillet(cut, edges, fillet);
  } finally {
    ops.release(cut);
  }
}

function build<S>(ops: KernelOps<S>, recipe: ShapeRecipe, child: Child<S>): S | null {
  switch (recipe.op) {
    case 'solid':
      return ops.solid(recipe.entity);
    case 'boolean':
      return buildBoolean(ops, recipe, child);
    case 'fillet':
    case 'chamfer':
      return buildEdgeBlend(ops, recipe, child);
    case 'blend':
      return buildBlend(ops, recipe, child);
    case 'shell': {
      const source = child(recipe.source);
      return source === null ? null : ops.shell(source, recipe.thickness, recipe.openNear);
    }
    case 'place': {
      const source = child(recipe.source);
      return source === null ? null : ops.place(source, recipe.position, recipe.rotation);
    }
    case 'faceOp': {
      const source = child(recipe.source);
      return source === null || ops.faceOp === undefined ? null : ops.faceOp(source, faceOpParamsOf(recipe));
    }
    case 'scale': {
      const source = child(recipe.source);
      return source === null ? null : ops.scale(source, recipe.factor);
    }
    case 'deform': {
      const source = child(recipe.source);
      return source === null || ops.deform === undefined ? null : ops.deform(source, recipe);
    }
    case 'brep':
      return ops.brep?.(recipe.blob) ?? null;
    case 'emboss': {
      const source = child(recipe.source);
      return source === null || ops.emboss === undefined ? null : ops.emboss(source, embossParamsOf(recipe));
    }
    case 'faceSlab':
    case 'sheetSolid':
    case 'faceBlend':
    case 'fullRound':
      return null;
    case 'feature':
      return buildFeature(ops, recipe, child);
  }
}

type OnNative<S> = <T>(handle: ShapeHandle, query: (shape: S) => T | null) => T | null;

/** The public port over `ops`: handles resolve to natives (null shape or any throw -> null, never an exception). */
function faceQueryPort<S>(ops: FaceQueryOps<S> | undefined, onNative: OnNative<S>): FaceQueryPort | undefined {
  if (ops === undefined) return undefined;
  const guard =
    <A extends unknown[], T>(query: (shape: S, ...args: A) => T | null) =>
    (handle: ShapeHandle, ...args: A): T | null => {
      try {
        return onNative(handle, (shape) => query(shape, ...args));
      } catch (error) {
        if (error instanceof Error && error.message.startsWith(SHAPE_NOT_CACHED)) throw error;
        console.warn(`[kernel] face query failed: ${errorMessage(error)}`);
        return null;
      }
    };
  return {
    faceDetails: guard(ops.faceDetails),
    faceContains: guard(ops.faceContains),
    faceGraph: guard(ops.faceGraph),
    faceGeometry: guard(ops.faceGeometry),
    projectOnFace: guard(ops.projectOnFace),
    evaluateFace: guard(ops.evaluateFace),
    tessellateFace: guard(ops.tessellateFace),
    faceSamples: guard(ops.faceSamples),
    edgeSamples: guard(ops.edgeSamples),
    edgeContinuity: guard(ops.edgeContinuity),
    ...(ops.blendSections === undefined ? {} : { blendSections: guard(ops.blendSections) }),
    distance: guard(ops.distance),
    bspline: guard(ops.bspline),
    projectCurves: guard(ops.projectCurves),
  };
}

/** Leaves of the union tree `b` (at most `limit`: the claimed `many` never sizes the cache beyond what the tree really holds). */
function toolLeaves(b: ShapeRecipe, limit: number): number {
  let leaves = 0;
  const stack: ShapeRecipe[] = [b];
  for (let node = stack.pop(); node !== undefined && leaves < limit; node = stack.pop()) {
    if (node.op === 'boolean' && node.boolean === 'union') stack.push(node.a, node.b);
    else leaves++;
  }
  return leaves;
}

/** Entries of the tight-box memo per kernel (also the host memo of `IsolatedKernel`: evaluated recipe keys and boxes). */
export const BOUNDS_CAPACITY = 4096;

/**
 * Wrap native ops as a recipe-evaluating `GeometryKernel` with an LRU of `capacity` native shapes. Failed recipes (null) are cached too, so
 * a refused fillet is not retried on every replay.
 */
export function kernelFromOps<S>(ops: KernelOps<S>, baseCapacity = 128): CachingKernel {
  /** Grows (never shrinks) to keep every leaf of a many-tool boolean: a fixed bound would evict and rebuild them on re-evaluation. */
  let capacity = baseCapacity;
  const shapes = new Map<string, S | null>();
  const meshes = new Map<string, MeshData | null>();
  const explicitMeshes = new Map<string, Map<string, MeshData>>();
  let depth = 0;
  let builds = 0;
  let epoch = ops.failureEpoch?.() ?? 0;
  const safeRelease = (shape: S): void => {
    try {
      ops.release(shape);
    } catch {
      /* already released */
    }
  };
  const evict = (): void => {
    for (const key of shapes.keys()) {
      if (shapes.size <= capacity) return;
      const shape = shapes.get(key);
      shapes.delete(key);
      meshes.delete(key);
      explicitMeshes.delete(key);
      if (shape !== null && shape !== undefined) safeRelease(shape);
    }
  };
  /** After a degrading failure every cached null may be spurious: forget them. */
  const forgetFailuresIfDegraded = (): void => {
    const now = ops.failureEpoch?.() ?? 0;
    if (now === epoch) return;
    epoch = now;
    for (const [key, shape] of shapes) if (shape === null) shapes.delete(key);
    for (const [key, mesh] of meshes) if (mesh === null) meshes.delete(key);
  };
  const evaluateNative = (recipe: ShapeRecipe): S | null => {
    const key = recipeKey(recipe);
    if (shapes.has(key)) {
      const hit = shapes.get(key) ?? null;
      shapes.delete(key);
      shapes.set(key, hit); // most recent
      return hit;
    }
    if (recipe.op === 'boolean' && recipe.many !== undefined && recipe.many <= MAX_BOOLEAN_TOOLS)
      capacity = Math.max(capacity, 2 * toolLeaves(recipe.b, recipe.many) + 16);
    let shape: S | null;
    try {
      builds++;
      shape = build(ops, recipe, evaluateNative);
    } catch (error) {
      console.warn(`[kernel] ${recipe.op} failed: ${errorMessage(error)}`);
      shape = null;
    }
    shapes.set(key, shape);
    return shape;
  };
  /** Run one public call; evict (and retry-proof cached failures) only once the outermost ends. */
  const call = <T>(body: () => T): T => {
    if (depth === 0) forgetFailuresIfDegraded();
    depth++;
    try {
      return body();
    } finally {
      depth--;
      if (depth === 0) {
        evict();
        forgetFailuresIfDegraded();
      }
    }
  };
  const nativeOf = (handle: ShapeHandle): S | null => {
    const { key, recipe } = bodyOf(handle);
    if (recipe !== undefined) return evaluateNative(recipe);
    if (!shapes.has(key)) throw new Error(`${SHAPE_NOT_CACHED}: ${key}`);
    return shapes.get(key) ?? null;
  };
  /** Mesh at explicit deflections, cached apart from the display mesh (a null is not kept: a refusal at one tolerance says nothing about another). */
  const explicitMesh = (handle: ShapeHandle, key: string, options: TessellationOptions): MeshData | null => {
    const variant = `${options.linearDeflection}|${options.angularDeflection}`;
    const kept = explicitMeshes.get(key)?.get(variant);
    if (kept !== undefined) return kept;
    const shape = nativeOf(handle);
    const mesh = shape === null ? null : ops.tessellate(shape, options);
    if (mesh === null) return null;
    const variants = explicitMeshes.get(key) ?? new Map<string, MeshData>();
    if (variants.size >= EXPLICIT_VARIANTS_PER_SHAPE) variants.delete(variants.keys().next().value as string);
    variants.set(variant, mesh);
    explicitMeshes.set(key, variants);
    return mesh;
  };
  const analyzeOps = ops.analyze?.bind(ops);
  const distanceOps = ops.distance?.bind(ops);
  const faceQuery = faceQueryPort(ops.faceQuery, (handle, query) =>
    call(() => {
      const shape = nativeOf(handle);
      return shape === null ? null : query(shape);
    }),
  );
  const massOps = ops.massProperties?.bind(ops);
  const boundsOps = ops.shapeBounds?.bind(ops);
  /** Tight boxes by shape key (a box answers one native round trip; a null is not kept: a refusal may be transient). */
  const boundsKept = new LruCache<{ readonly min: Vec3; readonly max: Vec3 }>(BOUNDS_CAPACITY);
  const loadBlobOps = ops.loadBlob?.bind(ops);
  const loadedBlobs = new Set<string>();
  const importOps = ops.importShapes?.bind(ops);
  const assemblyOps = ops.exportStepAssembly?.bind(ops);
  const infoOps = ops.info?.bind(ops);
  return {
    ...(faceQuery === undefined ? {} : { faceQuery }),
    ...(ops.name === undefined ? {} : { name: ops.name }),
    ...(infoOps === undefined
      ? {}
      : {
          info: (): KernelInfo => {
            const own = infoOps();
            const wired = [
              ...(analyzeOps === undefined ? [] : ['analyze']),
              ...(distanceOps === undefined ? [] : ['distance']),
              ...(massOps === undefined ? [] : ['massProperties']),
              ...(boundsOps === undefined ? [] : ['shapeBounds']),
              ...(importOps === undefined ? [] : ['importShapes']),
              ...(assemblyOps === undefined ? [] : ['exportStepAssembly']),
              ...(faceQuery === undefined ? [] : ['faceQuery']),
              ...(ops.brep === undefined ? [] : ['brepBlobs']),
            ];
            return { ...own, capabilities: [...new Set([...own.capabilities, ...wired])] };
          },
        }),
    ...(assemblyOps === undefined
      ? {}
      : {
          exportStepAssembly: (occurrences: readonly StepOccurrence[]): string | null =>
            call(() => {
              const parts = new Map<StepAssemblyPart, StepAssemblyPart<S> | null>();
              const nativePart = (source: StepAssemblyPart): StepAssemblyPart<S> | null => {
                const known = parts.get(source);
                if (known !== undefined) return known;
                parts.set(source, null);
                const natives = source.shapes.map(nativeOf);
                if (natives.some((shape) => shape === null)) return null;
                const children: StepOccurrence<S>[] = [];
                for (const child of source.children ?? []) {
                  const part = nativePart(child.part);
                  if (part === null) return null;
                  children.push({ ...child, part });
                }
                const native: StepAssemblyPart<S> = { shapes: natives as S[], ...(children.length > 0 ? { children } : {}) };
                parts.set(source, native);
                return native;
              };
              const placed: StepOccurrence<S>[] = [];
              for (const occurrence of occurrences) {
                const part = nativePart(occurrence.part);
                if (part === null) return null;
                placed.push({ ...occurrence, part });
              }
              return assemblyOps(placed);
            }),
        }),
    ...(importOps === undefined ? {} : { importShapes: (format, text, options) => call(() => importOps(format, text, options)) }),
    ...(loadBlobOps === undefined
      ? {}
      : {
          loadBlob: (sha256: string, brep: string): void => {
            if (loadedBlobs.has(sha256)) return;
            if (sha256Hex(brep) !== sha256) {
              console.warn(`[kernel] KRN_BLOB_HASH_MISMATCH: blob ${sha256} refused (its text hashes differently)`);
              return;
            }
            loadBlobOps(sha256, brep);
            loadedBlobs.add(sha256);
            for (const [key, shape] of shapes) if (shape === null) shapes.delete(key); // a null may have been "blob missing"
            for (const [key, mesh] of meshes) if (mesh === null) meshes.delete(key);
          },
        }),
    ...(analyzeOps === undefined
      ? {}
      : {
          analyze: (handle: ShapeHandle): ShapeAnalysis | null =>
            call(() => {
              const shape = nativeOf(handle);
              return shape === null ? null : analyzeOps(shape);
            }),
        }),
    ...(massOps === undefined
      ? {}
      : {
          massProperties: (handle: ShapeHandle): ExactMassProperties | null =>
            call(() => {
              const shape = nativeOf(handle);
              return shape === null ? null : massOps(shape);
            }),
        }),
    ...(boundsOps === undefined
      ? {}
      : {
          shapeBounds: (handle: ShapeHandle): { readonly min: Vec3; readonly max: Vec3 } | null =>
            call(() => {
              const { key } = bodyOf(handle);
              const kept = boundsKept.get(key);
              if (kept !== undefined) return kept;
              const shape = nativeOf(handle);
              const box = shape === null ? null : boundsOps(shape);
              if (box !== null) boundsKept.set(key, box);
              return box;
            }),
        }),
    ...(distanceOps === undefined
      ? {}
      : {
          distance: (a: ShapeHandle, b: ShapeHandle, maxDistance: number): ShapeDistance | null =>
            call(() => {
              const [first, second] = [nativeOf(a), nativeOf(b)];
              return first === null || second === null ? null : distanceOps(first, second, maxDistance);
            }),
        }),
    supports: (op) =>
      op === 'brep'
        ? ops.brep !== undefined
        : op === 'emboss'
          ? ops.emboss !== undefined
          : op === 'faceOp'
            ? ops.faceOp !== undefined
            : op === 'deform'
              ? ops.deform !== undefined
              : !(ops.unsupported?.has(op) ?? false),
    supportsDeform: (law) => ops.deform !== undefined && (ops.deformLaws?.has(law.kind) ?? true),
    evaluate: (recipe) => call(() => (evaluateNative(recipe) === null ? null : handleOf(recipe))),
    ...(ops.honoursTessellationOptions === true ? { honoursTessellationOptions: true } : {}),
    tessellate: (handle, options) =>
      call(() => {
        const { key } = bodyOf(handle);
        if (options !== undefined && ops.honoursTessellationOptions === true) return explicitMesh(handle, key, options);
        if (meshes.has(key)) return meshes.get(key) ?? null;
        const shape = nativeOf(handle);
        const mesh = shape === null ? null : ops.tessellate(shape);
        meshes.set(key, mesh);
        return mesh;
      }),
    topology: (handle) =>
      call(() => {
        const shape = nativeOf(handle);
        return shape === null ? null : ops.topology(shape);
      }),
    exportStep: (handles) =>
      call(() => {
        const natives = handles.map(nativeOf);
        if (natives.some((shape) => shape === null)) return null;
        return ops.exportStep(natives as S[]);
      }),
    cachedShapeCount: () => shapes.size,
    buildCount: () => builds,
    clear: () => {
      for (const shape of shapes.values()) if (shape !== null) safeRelease(shape);
      shapes.clear();
      meshes.clear();
      explicitMeshes.clear();
    },
  };
}
