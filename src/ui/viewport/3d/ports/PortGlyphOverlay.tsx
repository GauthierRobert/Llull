// An arrow at the flange face of every equipment nozzle, pointing away from the equipment (toward the pipe). Ports come from the
// read-only query `equipment_ports`, recomputed when the document changes (never on selection). Inside the floating-origin group;
// toggled in the equipment data-sheet section (usePortGlyphStore). Every arrow is one instance of a unit arrow (rim shaft, rim head,
// shaft, head: four InstancedMeshes, two materials): a plant's 600 nozzles were 2 400 transparent meshes and 1 200 materials.

import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import type * as THREE from 'three';
import { MM_PER_UNIT } from '@core/model/units';
import { useDocumentWithoutSelection } from '@ui/store/useDocumentWithoutSelection';
import { usePortGlyphStore } from '@ui/store/portGlyphStore';
import { runQuery } from '@ui/services/localQuery';
import { useDisposable } from '../../useDisposable';
import { HEAD_GEOMETRY, SHAFT_GEOMETRY } from '../arrows/geometry';
import { useGlyphMaterial, HALO_OPACITY } from '../arrows/materials';
import { useHandlePalette } from '../arrows/palette';
import { parsePortGlyphs, portArrowMatrices } from './portGlyphs';

const PORT_COLOR = '#22d3ee';
const PORT_OPACITY = 0.95;
const RENDER_ORDER = 998;
/** The unit arrow in the app's proportions (arrows/geometry), length 1; ports keep world size: it stands for the nozzle's size. */
const HEAD = 0.34;
const RADIUS = 0.035;
const HEAD_RADIUS = 0.13;
const EDGE = 0.022;
const SHAFT = 1 - HEAD;

interface UnitArrow {
  readonly rimShaft: THREE.BufferGeometry;
  readonly rimHead: THREE.BufferGeometry;
  readonly shaft: THREE.BufferGeometry;
  readonly head: THREE.BufferGeometry;
  dispose(): void;
}

function unitArrow(): UnitArrow {
  const shaft = (radius: number): THREE.BufferGeometry => SHAFT_GEOMETRY.clone().scale(radius, SHAFT, radius);
  const head = (radius: number, length: number, base: number): THREE.BufferGeometry =>
    HEAD_GEOMETRY.clone().scale(radius, length, radius).translate(0, base, 0);
  const parts = {
    rimShaft: shaft(RADIUS + EDGE),
    rimHead: head(HEAD_RADIUS + EDGE * 1.3, HEAD + EDGE * 2.8, SHAFT - EDGE),
    shaft: shaft(RADIUS),
    head: head(HEAD_RADIUS, HEAD, SHAFT),
  };
  return { ...parts, dispose: () => Object.values(parts).forEach((geometry) => geometry.dispose()) };
}

interface ArrowPartProps {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  matrices: Float32Array;
  renderOrder: number;
}

function ArrowPart({ geometry, material, matrices, renderOrder }: ArrowPartProps): React.ReactElement {
  const count = matrices.length / 16;
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (mesh === null) return;
    mesh.instanceMatrix.array.set(matrices);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [matrices]);
  // A new count needs a new InstancedMesh (its matrix buffer is sized at construction).
  return <instancedMesh key={count} ref={ref} args={[geometry, material, count]} renderOrder={renderOrder} frustumCulled={false} />;
}

export function PortGlyphOverlay(): React.ReactElement | null {
  const document = useDocumentWithoutSelection();
  const shown = usePortGlyphStore((s) => s.shown);
  const invalidate = useThree((state) => state.invalidate);
  const hasEquipment = document.building !== undefined;
  const ports = useMemo(
    () => (shown && hasEquipment ? parsePortGlyphs(runQuery('equipment_ports').data) : []),
    // `document` drives the recomputation: the query reads it from the store.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shown, hasEquipment, document],
  );
  const mmPerUnit = MM_PER_UNIT[document.units];
  const matrices = useMemo(() => portArrowMatrices(ports, mmPerUnit), [ports, mmPerUnit]);
  const arrow = useDisposable(unitArrow, []);
  const palette = useHandlePalette();
  const material = useGlyphMaterial(PORT_COLOR, PORT_OPACITY);
  const rim = useGlyphMaterial(palette.halo, PORT_OPACITY * HALO_OPACITY);
  useEffect(() => invalidate(), [matrices, invalidate]);
  if (ports.length === 0) return null;
  return (
    <group name="equipment-ports">
      <ArrowPart geometry={arrow.rimShaft} material={rim} matrices={matrices} renderOrder={RENDER_ORDER - 1} />
      <ArrowPart geometry={arrow.rimHead} material={rim} matrices={matrices} renderOrder={RENDER_ORDER - 1} />
      <ArrowPart geometry={arrow.shaft} material={material} matrices={matrices} renderOrder={RENDER_ORDER} />
      <ArrowPart geometry={arrow.head} material={material} matrices={matrices} renderOrder={RENDER_ORDER} />
    </group>
  );
}
