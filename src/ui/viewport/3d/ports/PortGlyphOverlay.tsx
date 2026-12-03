// An arrow at the flange face of every equipment nozzle, pointing away from the equipment (toward the pipe). Ports come from the
// read-only query `equipment_ports`, recomputed when the document changes (never on selection). Inside the floating-origin group;
// toggled in the equipment data-sheet section (usePortGlyphStore). Every arrow is one instance of a unit arrow (rim shaft, rim head,
// shaft, head: four InstancedMeshes, two shared materials): a plant's 600 nozzles were 2 400 transparent meshes and 1 200 materials.

import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { MM_PER_UNIT } from '@core/model/units';
import { useDocumentWithoutSelection } from '@ui/store/useDocumentWithoutSelection';
import { usePortGlyphStore } from '@ui/store/portGlyphStore';
import { runQuery } from '@ui/services/localQuery';
import { useDisposable } from '../../useDisposable';
import { parsePortGlyphs, portArrowMatrices } from './portGlyphs';

const PORT_COLOR = '#22d3ee';
const PORT_OPACITY = 0.9;
/** Same rim as ArrowShape: dark, 70 % of the glyph's opacity, drawn first. */
const RIM_COLOR = '#0b1220';
const RIM_OPACITY = PORT_OPACITY * 0.7;
const RENDER_ORDER = 998;
/** The unit arrow (ArrowShape at length 1): head 0.35 long, shaft radius 0.035, head radius 3.2 x shaft, rim 0.6 x shaft radius. */
const HEAD = 0.35;
const RADIUS = 0.035;
const HEAD_RADIUS = RADIUS * 3.2;
const EDGE = RADIUS * 0.6;
const SHAFT = 1 - HEAD;

interface UnitArrow {
  readonly rimShaft: THREE.BufferGeometry;
  readonly rimHead: THREE.BufferGeometry;
  readonly shaft: THREE.BufferGeometry;
  readonly head: THREE.BufferGeometry;
  dispose(): void;
}

function unitArrow(): UnitArrow {
  const parts = {
    rimShaft: new THREE.CylinderGeometry(RADIUS + EDGE, RADIUS + EDGE, SHAFT + EDGE, 10).translate(0, SHAFT / 2, 0),
    rimHead: new THREE.ConeGeometry(HEAD_RADIUS + EDGE * 1.6, HEAD + EDGE * 3, 20).translate(0, 1 - HEAD / 2 + EDGE * 0.5, 0),
    shaft: new THREE.CylinderGeometry(RADIUS, RADIUS, SHAFT, 10).translate(0, SHAFT / 2, 0),
    head: new THREE.ConeGeometry(HEAD_RADIUS, HEAD, 20).translate(0, 1 - HEAD / 2, 0),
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
  const material = useDisposable(
    () => new THREE.MeshBasicMaterial({ color: PORT_COLOR, transparent: true, opacity: PORT_OPACITY, depthTest: false }),
    [],
  );
  const rim = useDisposable(
    () => new THREE.MeshBasicMaterial({ color: RIM_COLOR, transparent: true, opacity: RIM_OPACITY, depthTest: false, toneMapped: false }),
    [],
  );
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
