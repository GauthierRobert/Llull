/**
 * Execution context — the injected dependencies of one `execute` call.
 * @invariant `CommandDefinition.run` always receives a context (`execute` / `runCommand` pass it); a command reads its kernel, registry and
 *   the other per-call ports (physics, geometry queries, mesh / field engines, libraries, image assets, time series, raster, path trace,
 *   media, fonts, signature) from it (architecture L9).
 * @invariant ids: commands mint through the ambient step-scoped source (`nextId`, `@lib/id`), which `runInContext` binds to `ctx.ids`; a
 *   command reads `ctx.ids` directly only where it hands the source on. `execute` sets `ctx.ids` to `stepIdSource(step)` for a mutating step.
 * @invariant load-time globals: code that runs without a context reads the installed port itself — restore / validation of a saved document
 *   (`getMeshAssetPort()` in persistence guards and the implicit plugin's restore, `getFieldEngine()` there too) and plugin derivation
 *   guards / afterLoad hooks (`execute` in the ambient context). Hosts install those globals once (`setMeshAssetPort`, `setImageAssetPort`,
 *   `setFieldEngine`); `defaultContext()` snapshots the per-call ports, not `meshAssets`, which a host passes per call (the one command
 *   fallback to the installed store: twin file sources, `twin/sourceBatch.ts`).
 * @invariant contexts nest: a command that calls `execute` (build_project, replay, recipes) runs the inner command in the caller's context
 *   unless it passes its own.
 */

import { getGeometryKernel } from '../geometry/kernel';
import { getGeometryQueryEngine } from '../geometry/geometryQueries';
import { getSpatialIndex } from '../geometry/spatialIndex';
import { type PairCache, createPairCache } from '../geometry/assemblyCheck/pairCache';
import { getImageAssetPort } from '../geometry/imageAssets';
import { getTimeSeriesPort } from '../geometry/timeSeries';
import { getMeshCodecPort } from '../geometry/meshCodec';
import { getMeshTilePort } from '../geometry/meshTiles';
import { getMeshProcessingEngine } from '../geometry/mesh/engine';
import { getFieldEngine } from '../geometry/field/engine';
import { getPhysicsEngine, getReferencePhysicsEngine } from '../dynamics/physicsEngine';
import { getMaterialLibraryProvider } from './libraryPort';
import { getSignaturePort } from './signaturePort';
import { getRasterPort } from './rasterPort';
import { getPathTracePort } from './pathTracePort';
import { getHiddenLinePort } from '../geometry/drawingTracePort';
import { getMediaPort } from './mediaPort';
import { getFontProvider } from './fontPort';
import { entityPropertyProviders } from '../plugins/host';
import { entityPropertyBag } from '../geometry/entityProperties';
import { type ReplayCache, createReplayCache } from './history/replayCache';
import { counterIdSource, withIdSource } from '../lib/id';
import type { ExecutionContext } from './types';
import { getCommand } from './commandTable';

let activeContext: ExecutionContext | null = null;

/** The value stored for `key`, created on first use. */
function getOrCreate<K extends object, V>(store: WeakMap<K, V>, key: K, create: () => V): V {
  let value = store.get(key);
  if (value === undefined) {
    value = create();
    store.set(key, value);
  }
  return value;
}

const replayCaches = new WeakMap<object, ReplayCache>();
const pairCaches = new WeakMap<object, PairCache>();
const NO_KERNEL = {};

/**
 * Context built from the process defaults: installed kernel, counter ids, registry. The kernel caches its own shapes by recipe key
 * (`kernelFromOps`), so no wrapper is needed here.
 */
export function defaultContext(): ExecutionContext {
  const kernel = getGeometryKernel();
  return {
    kernel,
    physics: getPhysicsEngine(),
    physicsReference: getReferencePhysicsEngine(),
    geometryQueries: getGeometryQueryEngine(),
    spatialIndex: getSpatialIndex(),
    meshProcessing: getMeshProcessingEngine(),
    fieldEngine: getFieldEngine(),
    libraries: getMaterialLibraryProvider(),
    imageAssets: getImageAssetPort(),
    timeSeries: getTimeSeriesPort(),
    meshCodec: getMeshCodecPort(),
    meshTiles: getMeshTilePort(),
    ...(getSignaturePort() !== null ? { humanSignature: getSignaturePort() } : {}),
    raster: getRasterPort(),
    pathTrace: getPathTracePort(),
    hiddenLines: getHiddenLinePort(),
    media: getMediaPort(),
    fonts: getFontProvider(),
    properties: (doc, entityId) => entityPropertyBag(doc, entityId, entityPropertyProviders()),
    ids: counterIdSource,
    registry: getCommand,
    projectDepth: 0,
    recipeDepth: 0,
    pairCache: getOrCreate(pairCaches, kernel ?? NO_KERNEL, () => createPairCache()),
    replayCache: getOrCreate(replayCaches, kernel ?? NO_KERNEL, createReplayCache),
  };
}

/** The context of the innermost running `execute`, else the process defaults. */
export function currentContext(): ExecutionContext {
  return activeContext ?? defaultContext();
}

/** Run `fn` with `context` active (ids minted through `context.ids`). */
export function runInContext<T>(context: ExecutionContext, fn: () => T): T {
  const previous = activeContext;
  activeContext = context;
  try {
    return withIdSource(context.ids, fn);
  } finally {
    activeContext = previous;
  }
}
