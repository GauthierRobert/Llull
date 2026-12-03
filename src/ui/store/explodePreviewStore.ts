// Live exploded-view preview (09 EXP): the slider's scale while it is dragged, and the explode the renderers last drew (`rendered`).
// Kept out of the viewport store so a slider tick wakes only the imperative transform writers, never a React render.

import { create } from 'zustand';
import type { EntityId, Vec3 } from '@core/model/types';

const NONE: ReadonlyMap<EntityId, Vec3> = new Map();

interface ExplodePreviewState {
  /** Scale shown while the Distance slider is dragged; null = the document's scale. */
  previewScale: number | null;
  /** Offsets of the active view at scale 1, as last drawn by the renderers. */
  renderedOffsets: ReadonlyMap<EntityId, Vec3>;
  /** Scale already baked into the drawn placements. */
  renderedScale: number;
  setPreviewScale: (scale: number | null) => void;
  publishRendered: (offsets: ReadonlyMap<EntityId, Vec3>, scale: number) => void;
}

export const useExplodePreviewStore = create<ExplodePreviewState>((set) => ({
  previewScale: null,
  renderedOffsets: NONE,
  renderedScale: 1,
  setPreviewScale: (previewScale) => set({ previewScale }),
  publishRendered: (renderedOffsets, renderedScale) => set({ renderedOffsets, renderedScale }),
}));
