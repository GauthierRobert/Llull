// Pure view rules of linked documents (RV1 RV-M5): which link an instance belongs to and what its overrides do to what is drawn.

import type { DocumentLink } from '@core/model/documentLink';
import type { CadDocument, Component, Entity, EntityId } from '@core/model/types';

const NO_LINKS: ReadonlyMap<EntityId, DocumentLink> = new Map();

/** instance entity id -> its link (empty without links). */
export function linksByInstance(links: CadDocument['links']): ReadonlyMap<EntityId, DocumentLink> {
  if (links === undefined) return NO_LINKS;
  const map = new Map<EntityId, DocumentLink>();
  for (const link of Object.values(links)) map.set(link.instanceId, link);
  return map.size === 0 ? NO_LINKS : map;
}

/** Instance ids that are not drawn at all: links hidden by their `visible` override. */
export function hiddenLinkInstances(byInstance: ReadonlyMap<EntityId, DocumentLink>): ReadonlySet<EntityId> {
  return new Set([...byInstance].filter(([, link]) => !link.overrides.visible).map(([id]) => id));
}

/** Instance ids of tiled links: streamed by the tile renderer, their members are never drawn. */
export function tiledLinkInstances(byInstance: ReadonlyMap<EntityId, DocumentLink>): ReadonlySet<EntityId> {
  return new Set([...byInstance].filter(([, link]) => link.tiles !== undefined && link.overrides.visible).map(([id]) => id));
}

/** The main component without the members the link's `hiddenEntityIds` hide (the same object when none is hidden). */
export function visibleMembers(component: Component, link: DocumentLink | undefined): Component {
  const hidden = link?.overrides.hiddenEntityIds;
  if (link === undefined || hidden === undefined || hidden.length === 0 || link.componentId !== component.id) return component;
  const skip = new Set(hidden);
  return { ...component, order: component.order.filter((id) => !skip.has(id)) };
}

/** `entity` drawn with the link's appearance override (nested instances forward it to their own members). */
export function withLinkAppearance(entity: Entity, link: DocumentLink | undefined): Entity {
  const appearance = link?.overrides.appearance;
  return appearance === undefined || entity.kind === 'instance' ? entity : { ...entity, appearance };
}
