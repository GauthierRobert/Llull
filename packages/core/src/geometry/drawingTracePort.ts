/**
 * Drawing trace port (gap 12 S3P-M7, native twin `llull-compute hlr`, crate `llull-hlr`): the outline edges of triangle bodies seen in one view, with the parts behind other bodies
 * split off. A host that has the native binary installs it as `ctx.hiddenLines`; a plugin that draws sheets (`systems/drawings`) uses it when present and its own TypeScript trace
 * otherwise, with the same lines after snapping. Core holds the contract only: no geometry runs here.
 */

/** The view of a trace: the sheet reads `u = uSign * p[uAxis]`, `v = p[vAxis]`; depth grows toward `viewer`; only `low <= p[depthAxis] <= high` is shown; `viewerPlane` draws cut lines. */
export interface HiddenLineView {
  readonly viewer: readonly [number, number, number];
  readonly uAxis: 0 | 1;
  readonly uSign: 1 | -1;
  readonly vAxis: 1 | 2;
  readonly depthAxis: 0 | 1 | 2;
  /** u0, v0, u1, v1 (world mm). */
  readonly rect: readonly [number, number, number, number];
  readonly low: number;
  readonly high: number;
  readonly viewerPlane: number;
}

/** One body: the world triangles of one entity, 9 numbers per triangle (x, y, z of the three corners). */
export interface HiddenLineBody {
  readonly positions: Float64Array;
  /** Keep the pieces of this body that lie behind other bodies (else they are dropped). */
  readonly wantHidden: boolean;
}

/** The lines of one body: pieces as u0, v0, u1, v1 (snapped to 1/1000 mm) and the number of edges it produced before hiding. */
export interface HiddenLineBodyLines {
  readonly visible: Float64Array;
  readonly hidden: Float64Array;
  readonly produced: number;
}

export type HiddenLineOutcome =
  | { readonly ok: true; readonly bodies: readonly HiddenLineBodyLines[] }
  | { readonly ok: false; readonly code: string; readonly message: string };

export interface HiddenLinePort {
  /** Traces `bodies` in `view`; the lines of each body in order. Pure: the same input gives the same lines. */
  trace(view: HiddenLineView, bodies: readonly HiddenLineBody[]): HiddenLineOutcome;
}

let installed: HiddenLinePort | null = null;

/** Install (or with null, remove) the process hidden-line tracer (`ctx.hiddenLines` of the default context). Composition roots / hosts only. */
export function setHiddenLinePort(port: HiddenLinePort | null): void {
  installed = port;
}

/** The installed native tracer, or null (the drawings plugin then traces in TypeScript). */
export function getHiddenLinePort(): HiddenLinePort | null {
  return installed;
}
