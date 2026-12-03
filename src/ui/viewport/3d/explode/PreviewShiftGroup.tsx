// Wrapper of one per-entity render branch: its position is the slider preview shift of the entity (09 EXP), written imperatively.

import { useCallback, useRef } from 'react';
import type * as THREE from 'three';
import type { EntityId } from '@core/model/types';
import { previewShift, usePreviewShift } from './previewShift';

export function PreviewShiftGroup({ entityId, children }: { entityId: EntityId; children: React.ReactNode }): React.ReactElement {
  const ref = useRef<THREE.Group>(null);
  // Written only while shifted (or to clear a shift): a body that never moves is never touched.
  const shifted = useRef(false);
  const apply = useCallback((): void => {
    const group = ref.current;
    const shift = previewShift(entityId);
    if (group === null || (shift === undefined && !shifted.current)) return;
    shifted.current = shift !== undefined;
    group.position.set(shift?.[0] ?? 0, shift?.[1] ?? 0, shift?.[2] ?? 0);
  }, [entityId]);
  usePreviewShift(apply);
  return (
    <group ref={ref} userData={{ entityId }}>
      {children}
    </group>
  );
}
