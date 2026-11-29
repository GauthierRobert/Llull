// Hand-off between the keyframe player and the clip player (frame-rate data, not React state): the entities as the keyframes pose them at
// the playhead. The clip player composes its motion over these instead of the stored pose, so a clip and a keyframe track on one entity
// add up instead of overwriting each other. Null when the document has no keyframes.

import type { CadDocument } from '@core/model/types';

type PosedEntities = CadDocument['entities'];

let base: PosedEntities | null = null;
let merged: { entities: unknown; base: unknown; result: PosedEntities } | null = null;

export function setKeyframeBase(posed: PosedEntities | null): void {
  base = posed;
}

/** `entities` with the keyframe-posed entities laid over them (the same object while neither changes); `entities` itself without a base. */
export function entitiesWithKeyframeBase(entities: PosedEntities): PosedEntities {
  if (base === null) return entities;
  if (merged === null || merged.entities !== entities || merged.base !== base)
    merged = { entities, base, result: { ...entities, ...base } };
  return merged.result;
}
