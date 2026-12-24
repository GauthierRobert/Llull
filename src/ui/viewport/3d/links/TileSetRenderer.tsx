// Streams and draws the tile set of one linked document (RV1 RV-M5). The instance entity's transform (position, Euler XYZ, scale: the units
// conversion included) places the tiles, which are stored in the component frame. Per frame (never setState): frustum + screen-space-error
// selection (tileSelect.ts), fetch of missing tiles (tileStreamer.ts), and the drawn tiles are the children of one imperative group, so a
// hidden tile is neither drawn nor raycast. A click on any tile selects the INSTANCE.

import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import type { DocumentLink } from '@core/model/documentLink';
import type { EntityId, InstanceEntity } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { useStore } from '@ui/store';
import { selectOnClick } from '@ui/viewport/selectClick';
import { ensureBvhSetup } from '../bvhSetup';
import { applyHiddenMembers, type TileMemberSource } from './tileMemberMesh';
import { hiddenKey, hiddenMemberIds } from './tileMembers';
import { createTileMaterial, setTileSelection } from './tileMaterial';
import { backendTileSource } from './tileSource';
import { frustumPlanes, matrixMaxScale, residentSet, selectTiles, worldSphereOf, type TileCamera } from './tileSelect';
import { TileStreamer } from './tileStreamer';
import { explodedPosition, rebaseTilePositions } from './tileTransform';
import { useReleaseOnCleanup } from '../../useDisposable';

interface TileSetRendererProps {
  instance: InstanceEntity;
  link: DocumentLink;
  selected: boolean;
  /** Active exploded-view offset of the link instance (render-only). */
  explodeShift?: Vec3 | undefined;
  onSelect: (id: EntityId, additive: boolean) => void;
}

/** Tile BVH rebuilds one frame may pay when the hidden set changes (~23 ms per 65k-triangle tile). */
const MAX_BVH_REBUILDS_PER_FRAME = 2;

function buildTileMesh(
  id: number,
  positions: Float32Array,
  indices: Uint32Array,
  colors: Float32Array,
  material: THREE.Material,
): THREE.Mesh {
  ensureBvhSetup();
  const geometry = new THREE.BufferGeometry();
  const rebased = rebaseTilePositions(positions);
  geometry.setAttribute('position', new THREE.BufferAttribute(rebased.positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundsTree();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `tile-${id}`;
  mesh.position.set(...rebased.center);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function disposeTileMesh(mesh: THREE.Mesh): void {
  mesh.geometry.disposeBoundsTree();
  mesh.geometry.dispose();
  mesh.removeFromParent();
}

function cameraInfo(camera: THREE.Camera, viewportHeight: number): TileCamera {
  const position: [number, number, number] = [camera.position.x, camera.position.y, camera.position.z];
  if (camera instanceof THREE.OrthographicCamera) {
    return { position, pixelsPerRadian: 0, pixelsPerUnit: viewportHeight / ((camera.top - camera.bottom) / camera.zoom) };
  }
  const fov = camera instanceof THREE.PerspectiveCamera ? camera.fov : 50;
  return { position, pixelsPerRadian: viewportHeight / (2 * Math.tan((fov * Math.PI) / 360)) };
}

export function TileSetRenderer({ instance, link, selected, explodeShift, onSelect }: TileSetRendererProps): React.ReactElement | null {
  const tiles = link.tiles;
  const tileKey = tiles?.key;
  const appearance = link.overrides.appearance;
  const invalidate = useThree((state) => state.invalidate);
  const placement = useRef<THREE.Group>(null);
  const root = useMemo(() => new THREE.Group(), []);
  const streamer = useRef<TileStreamer<THREE.Mesh> | null>(null);
  const material = useMemo(() => createTileMaterial(appearance), [appearance]);
  const order = useStore((state) => state.document.components[link.componentId]?.order);
  const hidden = useMemo(() => hiddenMemberIds(order, link.overrides.hiddenEntityIds), [order, link.overrides.hiddenEntityIds]);
  const hiddenState = useRef({ hidden, key: hiddenKey(hidden) });
  const memberSources = useRef(new WeakMap<THREE.Mesh, TileMemberSource>());
  const materialRef = useRef(material);
  const dirty = useRef(true);
  const lastView = useRef<number[]>([]);

  useEffect(() => {
    materialRef.current = material;
    streamer.current?.eachValue((mesh) => {
      mesh.material = material;
    });
    dirty.current = true;
    invalidate();
  }, [material, root, invalidate]);
  useReleaseOnCleanup(material, (built) => built.dispose());

  useEffect(() => {
    hiddenState.current = { hidden, key: hiddenKey(hidden) };
    dirty.current = true;
    invalidate();
  }, [hidden, invalidate]);

  useEffect(() => {
    setTileSelection(material, appearance, selected);
    invalidate();
  }, [material, appearance, selected, invalidate]);

  useEffect(() => {
    if (tileKey === undefined) return undefined;
    const created = new TileStreamer<THREE.Mesh>({
      key: tileKey,
      source: backendTileSource,
      build: (id, tile) => {
        const mesh = buildTileMesh(id, tile.positions, tile.indices, tile.colors, materialRef.current);
        memberSources.current.set(mesh, { indices: tile.indices, members: tile.members, appliedKey: '', shown: tile.indices.length });
        return mesh;
      },
      dispose: disposeTileMesh,
      onChange: () => {
        dirty.current = true;
        invalidate();
      },
    });
    streamer.current = created;
    created.start();
    return () => {
      created.dispose();
      root.clear();
      streamer.current = null;
    };
  }, [tileKey, root, invalidate]);

  useFrame(({ camera, size }) => {
    const active = streamer.current;
    const group = placement.current;
    if (active === null || active.manifest === null || group === null) return;
    group.updateWorldMatrix(true, false);
    const viewProjection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const signature = [...viewProjection.elements, ...group.matrixWorld.elements, size.height];
    if (!dirty.current && signature.every((value, index) => value === lastView.current[index])) return;
    dirty.current = false;
    lastView.current = signature;
    const world = group.matrixWorld.elements;
    const manifest = active.manifest;
    const selection = selectTiles({
      manifest,
      isLoaded: active.isLoaded,
      sphereOf: (tile) => worldSphereOf(tile.bounds, world),
      planes: frustumPlanes(viewProjection.elements),
      camera: cameraInfo(camera, size.height),
      worldScale: matrixMaxScale(world),
    });
    active.update(selection, residentSet(manifest, selection.draw));
    const drawn = new Set(selection.draw);
    for (const child of [...root.children]) {
      const id = Number(child.name.slice(5));
      if (!drawn.has(id)) root.remove(child);
    }
    let rebuilds = MAX_BVH_REBUILDS_PER_FRAME;
    let pending = false;
    for (const id of drawn) {
      const mesh = active.valueOf(id);
      if (mesh === undefined) continue;
      const source = memberSources.current.get(mesh);
      const { hidden: hiddenSet, key } = hiddenState.current;
      if (source !== undefined && source.appliedKey !== key) {
        if (rebuilds > 0) {
          if (applyHiddenMembers(mesh, source, hiddenSet, key)) rebuilds -= 1;
        } else pending = true;
      }
      if (mesh.parent !== root) root.add(mesh);
    }
    if (pending) {
      // tiles still showing the previous hidden set: keep selecting, and ask for the next frame
      dirty.current = true;
      invalidate();
    }
  });

  if (tiles === undefined) return null;
  return (
    <group
      ref={placement}
      name={`link-tiles-${link.id}`}
      position={explodedPosition(instance.position, explodeShift)}
      rotation={instance.rotation}
      scale={instance.scale ?? [1, 1, 1]}
      onClick={selectOnClick(instance.id, onSelect)}
    >
      <primitive object={root} />
    </group>
  );
}
