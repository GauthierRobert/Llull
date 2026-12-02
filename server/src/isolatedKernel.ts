/**
 * `GeometryKernel` running the native OCC kernel in a worker thread behind a SYNCHRONOUS call (post, `Atomics.wait`,
 * `receiveMessageOnPort`). An abort, hang or failed start kills only the worker; the next call respawns it.
 * @invariant handles cross the thread as plain data (they carry their recipe): a recycled worker's successor rebuilds them
 * @failure worker died / timed out / failed to start -> null result + console.warn, never a throw
 */
import { MessageChannel, Worker, receiveMessageOnPort, type MessagePort } from 'node:worker_threads';
import { debugWarn } from './debugLog';
import type { DeformLaw, DeformRegion } from '@core/model/deform';
import type { Vec3 } from '@core/model/types';
import type { GeometryKernel, ShapeAnalysis, ShapeDistance, ShapeHandle, StepOccurrence } from '@core/geometry/kernel';
import type {
  BlendReport,
  BooleanReport,
  DeformReport,
  ExactMassProperties,
  ImportShapesResult,
  KernelInfo,
  PairCheckRequest,
  PairCheckResult,
} from '@core/geometry/kernelPorts';
import type { ExchangeWriteRequest, ImportExchangeResult } from '@core/geometry/kernelExchange';
import type { MeshToBrepResult } from '@core/geometry/kernelMeshBrep';
import { errorMessage } from '@lib/errorMessage';
import { BOUNDS_CAPACITY, handleKey, handleOf, keyOnlyHandle, SHAPE_NOT_CACHED } from '@core/geometry/shapeKernel';
import { recipeKey } from '@core/geometry/shapeRecipe';
import { LruCache } from '@lib/lruCache';
import { unsupportedOp } from '@core/geometry/operandRecipe';
import type { FaceQueryPort } from '@core/geometry/kernelPorts';
import { STATUS_DIED, STATUS_READY, STATUS_REPLY, type KernelOperation, type KernelReply, type TestHook } from './kernelWorkerProtocol';

export interface IsolatedKernelOptions {
  readonly entry: string; // worker entry (nativeKernelWorker.ts/.js)
  readonly execArgv?: readonly string[];
  readonly callTimeoutMs?: number; // default 60 000: the deadline the sidecar enforces (KRN_TIMEOUT, it stays alive)
  readonly exchangeTimeoutMs?: number; // default 1 200 000 (20 min): deadline of exchange reads / writes (whole-plant STEP / IGES), which outlast modelling calls
  readonly killGraceMs?: number; // default 5 000: the worker is killed only this long after the deadline (last resort, TR-ASC-04)
  readonly startTimeoutMs?: number; // sidecar start, default 60 000
  readonly testHooks?: boolean; // enables `__abort` / `__hang`
  readonly workerData?: Readonly<Record<string, unknown>>; // extra entry inputs (the sidecar binary path)
}

export interface IsolatedKernel extends GeometryKernel {
  crashCount(): number; // worker died or was killed mid-call
  forceFailure(hook: TestHook): void;
  /** Spawn the worker now (idempotent); false + warning when it cannot start. */
  start(): boolean;
  dispose(): void;
}

/** Operations that translate a whole document or file (STEP / IGES read and write): they get `exchangeTimeoutMs`, not the modelling deadline. */
const EXCHANGE_OPERATIONS: ReadonlySet<string> = new Set(['writeExchange', 'importExchange', 'exportStepAssembly', 'importShapes']);

/** The classes a `checkPairs` entry may carry besides `clear` / `pending`. */
const PAIR_KINDS: ReadonlySet<string> = new Set(['touch', 'clearance', 'hard', 'containment']);

/** Tell the user what to raise: the text the commands show when a call was stopped for time. */
const timeoutRefusal = (op: string, ms: number, exchange: boolean): string =>
  `KRN_TIMEOUT: ${op} ran past its ${ms} ms deadline and was stopped; raise ${exchange ? 'LLULL_OCC_EXCHANGE_TIMEOUT_MS' : 'LLULL_OCC_TIMEOUT_MS'} (milliseconds) or split the request.`;

/**
 * Worker bootstrap: hooks death into the shared status word before loading the entry, so even a failed load wakes the server.
 * @invariant exit always writes STATUS_DIED + notifies; the server only clears status via compareExchange
 */
const BOOTSTRAP = `
const { workerData } = require('node:worker_threads');
const status = new Int32Array(workerData.statusBuffer);
process.on('exit', () => {
  Atomics.store(status, 0, ${STATUS_DIED});
  Atomics.notify(status, 0);
});
try {
  require(workerData.entry);
} catch (error) {
  console.error('[occt-worker] cannot load', workerData.entry, error);
  process.exit(1);
}
`;

interface LiveWorker {
  readonly worker: Worker;
  readonly port: MessagePort;
  readonly status: Int32Array;
  ready: boolean; // false until the worker reports its sidecar started
  readonly blobsSent: Set<string>; // document B-rep blobs this worker already holds
}

class WorkerDiedOnStartError extends Error {
  constructor() {
    super('OCC worker died on start');
    this.name = 'WorkerDiedOnStartError';
  }
}

const FACE_QUERY_METHODS = [
  'faceDetails',
  'faceContains',
  'faceGraph',
  'faceGeometry',
  'projectOnFace',
  'evaluateFace',
  'tessellateFace',
  'faceSamples',
  'edgeSamples',
  'edgeContinuity',
  'blendSections',
  'distance',
  'bspline',
  'projectCurves',
] as const satisfies readonly (keyof FaceQueryPort)[];

/**
 * Whether a sidecar with `capabilities` builds a deform node of `law` exactly. An `infinite` region needs the capability `deform-infinite`: a sidecar
 * built before it ignores the flag (header slot 15) and would silently build the clamped warp, a different body.
 */
export function nativeSupportsDeform(capabilities: readonly string[], law: DeformLaw, region?: DeformRegion): boolean {
  if (!capabilities.includes(law.kind === 'affine' ? 'gtransform' : 'deform')) return false;
  if (law.kind !== 'affine' && !NATIVE_WARP_LAWS.has(law.kind)) return false;
  if (law.kind === 'flowCurve' && law.base !== undefined && !capabilities.includes('deform-base-curve')) return false;
  // a flow onto a surface from a base sheet: an older warp ignores the second table and would take the base as the plane
  if (law.kind === 'flowSurface' && law.baseNodes !== undefined && !capabilities.includes('deform-base-sheet')) return false;
  // a B-spline or oriented lattice: an older warp ignores the trailer after the offsets and would build the Bernstein, frame-aligned lattice
  if (
    law.kind === 'lattice' &&
    (law.splineDegrees !== undefined || law.axes !== undefined) &&
    !capabilities.includes('deform-lattice-spline')
  )
    return false;
  return region?.infinite !== true || capabilities.includes('deform-infinite');
}

/** Law kinds the sidecar's exact warp (capability `deform`) builds; the others take the mesh path. */
const NATIVE_WARP_LAWS: ReadonlySet<string> = new Set([
  'twist',
  'taper',
  'stretch',
  'bend',
  'lattice',
  'point',
  'flowCurve',
  'flowSurface',
  'rbf',
]);

export function createIsolatedKernel(options: IsolatedKernelOptions): IsolatedKernel {
  const { entry } = options;
  const execArgv = options.execArgv !== undefined ? [...options.execArgv] : entry.endsWith('.ts') ? ['--require', 'tsx/cjs'] : undefined;
  const callTimeoutMs = options.callTimeoutMs ?? 60_000;
  const exchangeTimeoutMs = Math.max(options.exchangeTimeoutMs ?? 1_200_000, callTimeoutMs);
  const killGraceMs = options.killGraceMs ?? 5_000;
  const deadlineOf = (op: string): number => (EXCHANGE_OPERATIONS.has(op) ? exchangeTimeoutMs : callTimeoutMs);
  const startTimeoutMs = options.startTimeoutMs ?? 60_000;
  let live: LiveWorker | null = null;
  let crashes = 0;
  /** Every document blob the host loaded, kept to re-send to a worker that was recycled or restarted. */
  const blobs = new Map<string, string>();
  let describedAs: KernelInfo | null = null;
  /**
   * Pure memo keyed by recipeKey: recipes the worker evaluated successfully and their tight boxes (a refusal is not kept), so a repeated whole-document
   * bounds query is one local lookup per part. A hit hands out a key-only-capable handle: a worker that lost the shape answers SHAPE_NOT_CACHED and the
   * call is resent with the recipe. Bounded LRU (BOUNDS_CAPACITY, 4096 each); cleared whenever the worker goes away (kill, idle death, failed start).
   */
  const evaluated = new LruCache<true>(BOUNDS_CAPACITY);
  const boundsMemo = new LruCache<{ readonly min: Vec3; readonly max: Vec3 }>(BOUNDS_CAPACITY);

  const forgetMemo = (): void => {
    evaluated.clear();
    boundsMemo.clear();
  };

  const kill = (): void => {
    forgetMemo();
    if (live === null) return;
    live.port.close();
    void live.worker.terminate();
    live = null;
  };

  const launch = (): LiveWorker => {
    const statusBuffer = new SharedArrayBuffer(4);
    const status = new Int32Array(statusBuffer);
    const { port1, port2 } = new MessageChannel();
    const worker = new Worker(BOOTSTRAP, {
      eval: true,
      workerData: {
        ...options.workerData,
        entry,
        statusBuffer,
        port: port2,
        testHooks: options.testHooks === true,
        deadlineMs: callTimeoutMs,
      },
      transferList: [port2],
      ...(execArgv !== undefined ? { execArgv } : {}),
    });
    worker.on('error', () => undefined); // surfaced through the status word, not an event
    worker.unref();
    worker.on('exit', () => {
      if (live?.worker === worker) {
        live = null; // died while idle: the next call respawns
        forgetMemo();
      }
    });
    return { worker, port: port1, status, ready: false, blobsSent: new Set() };
  };

  const awaitReady = (candidate: LiveWorker): void => {
    if (candidate.ready) return;
    const { status } = candidate;
    const outcome = Atomics.wait(status, 0, 0, startTimeoutMs);
    if (outcome === 'timed-out' || Atomics.load(status, 0) !== STATUS_READY) {
      if (live === candidate) live = null;
      forgetMemo();
      candidate.port.close();
      void candidate.worker.terminate();
      throw outcome === 'timed-out' ? new Error('OCC worker start timed out') : new WorkerDiedOnStartError();
    }
    Atomics.compareExchange(status, 0, STATUS_READY, 0); // a death since the load stays flagged
    candidate.ready = true;
  };

  /** @invariant only a background-launched worker that died on start is relaunched (once); timeouts are not retried */
  const ensureLive = (): LiveWorker => {
    const launchedInBackground = live !== null;
    live ??= launch();
    try {
      awaitReady(live);
    } catch (error) {
      if (!launchedInBackground || !(error instanceof WorkerDiedOnStartError)) throw error;
      console.warn('[occt] the background-loaded worker died on start; launching a fresh one');
      live = launch();
      awaitReady(live);
    }
    return live;
  };

  const recycle = (): void => {
    kill();
    try {
      live = launch();
    } catch (error) {
      console.warn(`[occt] warm restart failed: ${errorMessage(error)}`);
    }
  };

  /** One synchronous request/reply with `target`; null (worker recycled) when it died or timed out. */
  const transact = (target: LiveWorker, op: KernelOperation | TestHook, args: readonly unknown[]): KernelReply | null => {
    const { port, status } = target;
    const deadlineMs = deadlineOf(op);
    const killAfterMs = deadlineMs + killGraceMs;
    port.postMessage({ op, args, deadlineMs });
    const outcome = Atomics.wait(status, 0, 0, killAfterMs);
    const state = Atomics.load(status, 0);
    if (outcome !== 'timed-out' && state === STATUS_REPLY) {
      const reply = receiveMessageOnPort(port)?.message as KernelReply | undefined;
      Atomics.compareExchange(status, 0, STATUS_REPLY, 0); // idle; a death since the reply stays flagged
      if (reply?.error !== undefined && !reply.error.startsWith(SHAPE_NOT_CACHED)) console.warn(`[occt] ${op} failed: ${reply.error}`);
      return reply ?? null;
    }
    crashes++;
    if (state !== STATUS_DIED) lastError = timeoutRefusal(op, deadlineMs, EXCHANGE_OPERATIONS.has(op));
    console.warn(
      state === STATUS_DIED
        ? `[occt] worker aborted during ${op}; restarting it and returning null`
        : `[occt] ${op} exceeded ${killAfterMs} ms (deadline ${deadlineMs} ms + grace); killing the worker and returning null`,
    );
    recycle();
    return null;
  };

  /** @invariant a request reaches a worker only after it holds every blob the host loaded (`brep` leaves evaluate there) */
  const exchange = (op: KernelOperation | TestHook, args: readonly unknown[]): KernelReply | null => {
    let target: LiveWorker;
    try {
      target = ensureLive();
      if (Atomics.load(target.status, 0) === STATUS_DIED) {
        kill(); // the worker died while idle (its exit event may not have run yet)
        target = ensureLive();
      }
    } catch (error) {
      console.warn(`[occt] ${errorMessage(error)}; returning null`);
      return null;
    }
    for (const [sha256, text] of blobs) {
      if (target.blobsSent.has(sha256)) continue;
      target.blobsSent.add(sha256);
      // a reply that recycled the worker leaves `target` killed: stop here, the next call respawns and re-sends every blob
      if (transact(target, 'loadBlob', [sha256, text]) === null || live !== target) return null;
    }
    return transact(target, op, args);
  };

  /** The error text of the latest evaluate or exchange call that answered null, or why its worker was killed (`lastRefusal`). */
  let lastError: string | null = null;
  const track = (op: KernelOperation | TestHook, reply: KernelReply | null): void => {
    if (op === 'evaluate' || op === 'checkPairs' || EXCHANGE_OPERATIONS.has(op)) {
      if (reply !== null && reply.result !== null && reply.result !== undefined) lastError = null;
      else lastError = reply?.error ?? lastError;
    }
  };
  const call = (op: KernelOperation | TestHook, args: readonly unknown[]): unknown => {
    lastError = null;
    const reply = exchange(op, args);
    track(op, reply);
    return reply?.result ?? null;
  };

  /** Output call with key-only handles first; on SHAPE_NOT_CACHED (evicted/recycled) retry with full recipes. */
  const shapeCall = (op: KernelOperation, handles: readonly ShapeHandle[], wrap: boolean, extra: readonly unknown[] = []): unknown => {
    const pack = (list: readonly ShapeHandle[]): unknown[] => (wrap ? [list] : [...list, ...extra]);
    const reply = exchange(op, pack(handles.map(keyOnlyHandle)));
    if (reply?.error?.startsWith(SHAPE_NOT_CACHED) !== true) return reply?.result ?? null;
    return call(op, pack(handles));
  };

  /** The sidecar's list read defensively: an entry with an unknown kind or bad numbers is null (the kernel cannot tell). */
  const checkedPairs = (result: unknown): (PairCheckResult | null)[] | null => {
    if (!Array.isArray(result)) return null;
    const finite = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value);
    const point = (value: unknown): boolean => Array.isArray(value) && value.length === 3 && value.every(finite);
    return result.map((entry: unknown) => {
      const found = entry as Partial<Record<keyof PairCheckResult, unknown>> | null;
      if (typeof found !== 'object' || found === null) return null;
      if (found.kind === 'clear' || found.kind === 'pending') return { kind: found.kind };
      if (!PAIR_KINDS.has(found.kind as string)) return null;
      const valid =
        finite(found.distance) &&
        finite(found.volume) &&
        (found.penetration === null || finite(found.penetration)) &&
        point(found.pointA) &&
        point(found.pointB);
      return valid ? (found as unknown as PairCheckResult) : null;
    });
  };

  /** Batch pair check: shapes travel key-only first; on SHAPE_NOT_CACHED the request is resent with the full recipes. */
  const checkPairs = (request: PairCheckRequest): ReturnType<NonNullable<GeometryKernel['checkPairs']>> => {
    const wired = (map: (shape: ShapeHandle) => ShapeHandle): unknown => ({
      shapes: request.shapes.map(map),
      pairs: request.pairs.map(({ a, b, volumeA, volumeB }) => [a, b, volumeA, volumeB]),
      tolerances: request.tolerances,
      ...(request.threads === undefined ? {} : { threads: request.threads }),
      ...(request.proximity === undefined ? {} : { proximity: request.proximity }),
    });
    lastError = null;
    const reply = exchange('checkPairs', [wired(keyOnlyHandle)]);
    track('checkPairs', reply);
    if (reply?.error?.startsWith(SHAPE_NOT_CACHED) !== true) return checkedPairs(reply?.result);
    return checkedPairs(call('checkPairs', [wired((shape) => shape)]));
  };

  /** Assembly STEP: parts keep their object identity through the structured clone, so one part stays one product. */
  const exportStepAssembly = (occurrences: readonly StepOccurrence[]): string | null => {
    const withShapes = (map: (shape: ShapeHandle) => ShapeHandle): StepOccurrence[] => {
      const parts = new Map<StepOccurrence['part'], StepOccurrence['part']>();
      const mapPart = (source: StepOccurrence['part']): StepOccurrence['part'] => {
        const known = parts.get(source);
        if (known !== undefined) return known;
        const children = source.children?.map((child) => ({ ...child, part: mapPart(child.part) }));
        const part = { shapes: source.shapes.map(map), ...(children === undefined ? {} : { children }) };
        parts.set(source, part);
        return part;
      };
      return occurrences.map((occurrence) => ({ ...occurrence, part: mapPart(occurrence.part) }));
    };
    lastError = null;
    const reply = exchange('exportStepAssembly', [withShapes(keyOnlyHandle)]);
    track('exportStepAssembly', reply);
    if (reply?.error?.startsWith(SHAPE_NOT_CACHED) !== true) return (reply?.result ?? null) as string | null;
    return call('exportStepAssembly', [withShapes((shape) => shape)]) as string | null;
  };

  /** Exchange write: shapes travel key-only first; on SHAPE_NOT_CACHED the request is resent with the full recipes. */
  const writeExchange = (request: ExchangeWriteRequest): string | null => {
    const withShapes = (map: (shape: ShapeHandle) => ShapeHandle): ExchangeWriteRequest => ({
      ...request,
      products: request.products.map((product) => ({
        ...product,
        solids: product.solids.map((solid) => ({ ...solid, shape: map(solid.shape) })),
      })),
    });
    lastError = null;
    const reply = exchange('writeExchange', [withShapes(keyOnlyHandle)]);
    track('writeExchange', reply);
    if (reply?.error?.startsWith(SHAPE_NOT_CACHED) !== true) return (reply?.result ?? null) as string | null;
    return call('writeExchange', [withShapes((shape) => shape)]) as string | null;
  };

  const faceQuery = Object.fromEntries(
    FACE_QUERY_METHODS.map((method) => [
      method,
      (shape: ShapeHandle, ...args: unknown[]) => shapeCall(`faceQuery.${method}`, [shape], false, args),
    ]),
  ) as unknown as FaceQueryPort;

  const info = (): KernelInfo => {
    describedAs ??= call('info', []) as KernelInfo | null;
    return describedAs ?? { capabilities: [] };
  };

  const supportsDeform = (law: DeformLaw, region?: DeformRegion): boolean => nativeSupportsDeform(info().capabilities, law, region);

  return {
    name: 'occt',
    faceQuery,
    supports: () => true,
    supportsDeform,
    // a law the sidecar cannot build is answered here, without the round trip and its warning
    evaluate: (recipe) => {
      if (unsupportedOp({ supports: () => true, supportsDeform }, recipe) === 'deform') {
        lastError = 'this kernel build cannot evaluate the deformation law or region';
        return null;
      }
      const key = recipeKey(recipe);
      if (evaluated.get(key) === true) {
        lastError = null;
        return handleOf(recipe);
      }
      if (call('evaluate', [recipe]) === null) return null;
      evaluated.set(key, true);
      return handleOf(recipe);
    },
    get honoursTessellationOptions(): boolean {
      return info().capabilities.includes('tessellateOptions');
    },
    tessellate: (shape, options) =>
      shapeCall('tessellate', [shape], false, options === undefined ? [] : [options]) as ReturnType<GeometryKernel['tessellate']>,
    topology: (shape) => shapeCall('topology', [shape], false) as ReturnType<GeometryKernel['topology']>,
    exportStep: (shapes) => shapeCall('exportStep', shapes, true) as ReturnType<GeometryKernel['exportStep']>,
    exportStepAssembly,
    writeExchange,
    importExchange: (format, text, options) => call('importExchange', [format, text, options]) as ImportExchangeResult | null,
    analyze: (shape) => shapeCall('analyze', [shape], false) as ShapeAnalysis | null,
    shapeBounds: (shape) => {
      const key = handleKey(shape);
      const kept = boundsMemo.get(key);
      if (kept !== undefined) {
        lastError = null;
        return kept;
      }
      const box = shapeCall('shapeBounds', [shape], false) as ReturnType<NonNullable<GeometryKernel['shapeBounds']>>;
      if (box === null) return null;
      const frozen = Object.freeze({
        min: Object.freeze([...box.min]) as unknown as Vec3,
        max: Object.freeze([...box.max]) as unknown as Vec3,
      });
      boundsMemo.set(key, frozen);
      return frozen;
    },
    massProperties: (shape) => shapeCall('massProperties', [shape], false) as ExactMassProperties | null,
    checkPairs,
    distance: (a, b, maxDistance) => shapeCall('distance', [a, b], false, [maxDistance]) as ShapeDistance | null,
    loadBlob: (sha256, brep) => void blobs.set(sha256, brep),
    blendReport: (recipe) => call('blendReport', [recipe]) as BlendReport | null,
    booleanReport: (recipe) =>
      recipe.op === 'boolean' && recipe.many !== undefined ? (call('booleanReport', [recipe]) as BooleanReport | null) : null,
    deformReport: (recipe) => (recipe.op === 'deform' ? (call('deformReport', [recipe]) as DeformReport | null) : null),
    lastRefusal: () => lastError,
    importShapes: (format, text, options) => call('importShapes', [format, text, options]) as ImportShapesResult | null,
    meshToBrep: (request) => call('meshToBrep', [request]) as MeshToBrepResult | null,
    info,
    crashCount: () => crashes,
    forceFailure: (hook) => void call(hook, []),
    start: () => {
      try {
        ensureLive();
        return true;
      } catch (error) {
        debugWarn(`[occt] ${errorMessage(error)}`);
        return false;
      }
    },
    dispose: kill,
  };
}
