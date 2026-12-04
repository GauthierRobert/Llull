// How the 3D camera is driven (UI-only, not persisted, never a command): orbit (CAD gestures + first-person keys), first-person walk or
// free fly; whether a right-drag look is in progress (it arms the WASD keys), and the key travel speed factor (wheel during a look).

import { create } from 'zustand';
import type { NavigationMode } from '@ui/viewport/3d/navigation/navigationMath';

/** Key travel speed factor range (wheel during a right-drag look, x1.25 per notch). */
export const MIN_SPEED_FACTOR = 1 / 64;
export const MAX_SPEED_FACTOR = 64;

interface NavigationState {
  mode: NavigationMode;
  /** A right-drag look is in progress: W A S D Q E move the camera instead of running their tool shortcuts. */
  looking: boolean;
  /** The keys moved the camera during the current look: its right-button release must not open the context menu. */
  lookTravelled: boolean;
  speedFactor: number;
  setMode(mode: NavigationMode): void;
  setLooking(looking: boolean): void;
  setSpeedFactor(speedFactor: number): void;
}

export const useNavigationStore = create<NavigationState>()((set) => ({
  mode: 'orbit',
  looking: false,
  lookTravelled: false,
  speedFactor: 1,
  setMode: (mode) => set({ mode }),
  setLooking: (looking) => set({ looking, lookTravelled: false }),
  setSpeedFactor: (speedFactor) =>
    set({ speedFactor: Number.isFinite(speedFactor) ? Math.min(MAX_SPEED_FACTOR, Math.max(MIN_SPEED_FACTOR, speedFactor)) : 1 }),
}));
