// What the Flight panel draws on the model (UI-only, never a command, not persisted): the flown path of the vehicle and the replay cursor.
// The panel publishes a run here; the 3D overlay reads it. Closing the panel clears it so a stale path never lingers on the design.

import { create } from 'zustand';
import type { Vec3 } from '@core/model/types';

interface FlightViewState {
  shown: boolean;
  /** Centre-of-mass path of the flown run, document units. */
  path: readonly Vec3[];
  /** Replay position: index into `path`. */
  cursor: number;
  setShown(shown: boolean): void;
  publish(path: readonly Vec3[]): void;
  setCursor(cursor: number): void;
}

export const useFlightViewStore = create<FlightViewState>()((set) => ({
  shown: true,
  path: [],
  cursor: 0,
  setShown: (shown) => set({ shown }),
  publish: (path) => set({ path, cursor: 0 }),
  setCursor: (cursor) => set({ cursor }),
}));
