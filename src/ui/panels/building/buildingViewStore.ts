// The open view of the Building panel (UI-only, never a command): the workflow cut into screens that each fit the eye.

import { create } from 'zustand';

export const BUILDING_VIEWS = ['model', 'check', 'quantities', 'deliver'] as const;
export type BuildingView = (typeof BUILDING_VIEWS)[number];

interface BuildingViewState {
  view: BuildingView;
  setView(view: BuildingView): void;
}

export const useBuildingViewStore = create<BuildingViewState>()((set) => ({ view: 'model', setView: (view) => set({ view }) }));
