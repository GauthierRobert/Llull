/** `useMemo` for a three.js resource, disposed when replaced or unmounted (R9). `deps` must list all `create` reads. */

import { useContext, useEffect, useMemo, useRef, type DependencyList } from 'react';
import type { BufferGeometry } from 'three';
import type { Vec2 } from '@core/model/types';
import { ViewContext, reclaim, releaseOrPark } from './viewResources';
import { anchoredGeometry } from './lineGeometry';

export function useDisposable<T extends { dispose: () => void }>(create: () => T, deps: DependencyList): T {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const resource = useMemo(create, deps);
  useReleaseOnCleanup(resource, disposeResource);
  return resource;
}

const disposeResource = (resource: { dispose: () => void }): void => resource.dispose();

/**
 * `release(resource)` when `resource` is replaced or unmounted (R9), but not merely because its kept-alive view was hidden
 * (viewResources). For owners that do not create the resource through `useDisposable`. `release` must depend on its argument only:
 * the one seen when `resource` first appears is used.
 */
export function useReleaseOnCleanup<T extends object>(resource: T | null | undefined, release: (resource: T) => void): void {
  const view = useContext(ViewContext);
  // One parking key per (owner, resource): two owners of one object (a geometry and its BVH) each get their release back.
  const keys = useRef(new WeakMap<object, object>());
  useEffect(() => {
    if (resource === null || resource === undefined) return undefined;
    let key = keys.current.get(resource);
    if (key === undefined) keys.current.set(resource, (key = {}));
    const parkedAs = key;
    reclaim(view, parkedAs);
    return () => releaseOrPark(view, parkedAs, () => release(resource));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the resource alone
  }, [view, resource]);
}

/**
 * The raycast BVH of `geometry` (three-mesh-bvh), built once and kept while the view is hidden: building a large one again on every reveal
 * is main-thread time. Does nothing where the prototype is not patched.
 */
export function useBoundsTree(geometry: BufferGeometry | undefined): void {
  useReleaseOnCleanup(geometry, disposeTree);
  useEffect(() => {
    if (geometry !== undefined && !geometry.boundsTree) geometry.computeBoundsTree?.();
  }, [geometry]);
}

const disposeTree = (geometry: BufferGeometry): void => geometry.disposeBoundsTree?.();

/** `anchoredGeometry`, rebuilt on `deps` and disposed with it. */
export function useAnchoredGeometry(
  vertices: () => ReadonlyArray<Vec2>,
  z: number,
  deps: DependencyList,
): { geometry: ReturnType<typeof anchoredGeometry>['geometry']; anchor: [number, number, number] } {
  const anchored = useDisposable(() => {
    const { geometry, anchor } = anchoredGeometry(vertices(), z);
    return { geometry, anchor, dispose: () => geometry.dispose() };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- caller supplies the deps
  }, deps);
  return anchored;
}
