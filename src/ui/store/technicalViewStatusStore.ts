// The 2D view's solids are being projected in the background (UI-only): the 2D viewport shows a small "updating" chip meanwhile.

import { create } from 'zustand';

interface TechnicalViewStatus {
  updating: boolean;
  setUpdating(updating: boolean): void;
}

export const useTechnicalViewStatus = create<TechnicalViewStatus>((set) => ({
  updating: false,
  setUpdating: (updating) => set({ updating }),
}));
