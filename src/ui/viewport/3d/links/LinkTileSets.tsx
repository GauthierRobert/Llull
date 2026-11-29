// The tiled links of the document, one streamed TileSetRenderer each (RV1 RV-M5).

import type { DocumentLink } from '@core/model/documentLink';
import type { EntityId, InstanceEntity } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { TileSetRenderer } from './TileSetRenderer';

export interface TiledLink {
  readonly instance: InstanceEntity;
  readonly link: DocumentLink;
}

export function LinkTileSets({
  links,
  selectionSet,
  explodeOffsets,
  onSelect,
}: {
  links: readonly TiledLink[];
  selectionSet: ReadonlySet<EntityId>;
  explodeOffsets: ReadonlyMap<EntityId, Vec3>;
  onSelect: (id: EntityId, additive: boolean) => void;
}): React.ReactElement | null {
  if (links.length === 0) return null;
  return (
    <group name="link-tile-sets">
      {links.map(({ instance, link }) => (
        <TileSetRenderer
          key={link.id}
          instance={instance}
          link={link}
          selected={selectionSet.has(instance.id)}
          explodeShift={explodeOffsets.get(instance.id)}
          onSelect={onSelect}
        />
      ))}
    </group>
  );
}
