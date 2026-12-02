// Shared frame of the per-solid review overlays (wrap, blend): while enabled, one `Item` per selected 3D solid (instances skipped), at
// most `limit` at once, under one named group; each item publishes its status lines to its overlay store while mounted.

import React, { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { is3D, type Entity } from '@core/model/types';
import { useStore } from '@ui/store';

interface SelectedSolidsOverlayProps {
  enabled: boolean;
  limit: number;
  /** Scene-graph group name. */
  name: string;
  Item: React.ComponentType<{ entity: Entity }>;
}

export function SelectedSolidsOverlay({ enabled, limit, name, Item }: SelectedSolidsOverlayProps): React.ReactElement | null {
  const drawn = useStore(
    useShallow((s) =>
      s.document.selection
        .flatMap((id) => {
          const entity = s.document.entities[id];
          return entity !== undefined && is3D(entity) && entity.kind !== 'instance' ? [entity] : [];
        })
        .slice(0, limit),
    ),
  );
  if (!enabled) return null;
  return (
    <group name={name}>
      {drawn.map((entity) => (
        <Item key={entity.id} entity={entity} />
      ))}
    </group>
  );
}

/** Publishes `lines` as the overlay status of `entityId` while mounted (cleared on unmount). */
export function useOverlayStatusLines(
  setStatus: (entityId: string, lines: readonly string[]) => void,
  entityId: string,
  lines: readonly string[],
): void {
  useEffect(() => {
    setStatus(entityId, lines);
    return () => setStatus(entityId, []);
  }, [entityId, lines, setStatus]);
}
