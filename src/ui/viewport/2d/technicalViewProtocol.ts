// Message protocol of the 2D technical-view worker (pure). The worker mirrors the solids it was sent: each request carries only the
// entities that changed since the previous one (object identity on the main thread), so its per-entity face cache (`technicalView`)
// survives edits and an edit re-projects one solid, not 11 000. The answer of an older key is dropped by the client.

import type { CadDocument, Entity, EntityId } from '@core/model/types';
import { type EntityDrawing, technicalView } from '@core/geometry/technicalView';
import { TOP_VIEW } from '@core/geometry/viewProjection';

export interface TechnicalViewRequest {
  readonly key: number;
  /** Solids new or changed since the previous request. */
  readonly upserts: ReadonlyArray<Entity>;
  /** Solids of the previous request that left the view. */
  readonly removed: ReadonlyArray<EntityId>;
  /** The ids of the view's solids, in drawing order. */
  readonly order: ReadonlyArray<EntityId>;
  /** The document's components, when they changed since the previous request. */
  readonly components?: CadDocument['components'];
  /** Section plane depth; null = no section. */
  readonly cutDepth: number | null;
}

export type TechnicalViewAnswer =
  | { readonly key: number; readonly drawings: EntityDrawing[] }
  | { readonly key: number; readonly error: string };

/** The worker's copy of the view: applies a request's changes, then projects. */
export class TechnicalViewMirror {
  private readonly solids = new Map<EntityId, Entity>();
  private components: CadDocument['components'] = {};

  answer(request: TechnicalViewRequest): TechnicalViewAnswer {
    try {
      for (const id of request.removed) this.solids.delete(id);
      for (const entity of request.upserts) this.solids.set(entity.id, entity);
      if (request.components !== undefined) this.components = request.components;
      const solids = request.order.flatMap((id) => {
        const entity = this.solids.get(id);
        return entity === undefined ? [] : [entity];
      });
      const cutDepth = request.cutDepth ?? Infinity;
      return { key: request.key, drawings: technicalView({ components: this.components }, solids, { frame: TOP_VIEW, cutDepth }) };
    } catch (error) {
      return { key: request.key, error: error instanceof Error ? error.message : String(error) };
    }
  }
}
