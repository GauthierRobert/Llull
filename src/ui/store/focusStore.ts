// The panel item highlighted on the model (UI-only, never a command): clicking a row in any side panel focuses it — its entities are
// selected and its markers (load points, probes, extrema, findings) are drawn as beacons in the 3D and 2D views with a value label.

import { create } from 'zustand';
import type { PanelFocus } from '@ui/viewModel/panelFocus';

interface FocusState {
  focus: PanelFocus | null;
  setFocus(focus: PanelFocus | null): void;
}

export const useFocusStore = create<FocusState>()((set) => ({ focus: null, setFocus: (focus) => set({ focus }) }));

/** Whether `key` is the highlighted item (rows draw their focused state from it). */
export function useIsFocused(key: string): boolean {
  return useFocusStore((s) => s.focus?.key === key);
}
