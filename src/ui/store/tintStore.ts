// Solids drawn in an override colour (UI-only), e.g. steel members coloured by their utilisation: the real geometry carries the
// verdict, so a diagonal brace reads exactly like the member it is. Four layers, lowest first: the active colour profile's
// (`profileTints`), keyframed colours (`keyframeTints`), an overlay's own tints (structural utilisation) and live-data colours
// (`liveTints`, RV-M7); `tints` is what the entity renderers read.

import { create } from 'zustand';

type TintMap = ReadonlyMap<string, string>;

interface TintState {
  /** The merged map the renderers read. */
  tints: TintMap;
  overlayTints: TintMap;
  profileTints: TintMap;
  keyframeTints: TintMap;
  liveTints: TintMap;
  setTints(tints: TintMap): void;
  setProfileTints(tints: TintMap): void;
  setKeyframeTints(tints: TintMap): void;
  setLiveTints(tints: TintMap): void;
}

const NONE: TintMap = new Map();

const orNone = (tints: TintMap): TintMap => (tints.size === 0 ? NONE : tints);

/** The layers laid over each other (later wins); the single non-empty layer itself when only one has entries. */
function merged(...layers: readonly TintMap[]): TintMap {
  const filled = layers.filter((layer) => layer.size > 0);
  if (filled.length === 0) return NONE;
  const [only] = filled;
  return filled.length === 1 && only !== undefined ? only : new Map(filled.flatMap((layer) => [...layer]));
}

type Layers = Pick<TintState, 'profileTints' | 'keyframeTints' | 'overlayTints' | 'liveTints'>;

const mergedOf = (layers: Layers): TintMap => merged(layers.profileTints, layers.keyframeTints, layers.overlayTints, layers.liveTints);

export const useTintStore = create<TintState>()((set) => ({
  tints: NONE,
  overlayTints: NONE,
  profileTints: NONE,
  keyframeTints: NONE,
  liveTints: NONE,
  setTints: (tints) => set((state) => ({ overlayTints: orNone(tints), tints: mergedOf({ ...state, overlayTints: orNone(tints) }) })),
  setProfileTints: (tints) => set((state) => ({ profileTints: orNone(tints), tints: mergedOf({ ...state, profileTints: orNone(tints) }) })),
  setKeyframeTints: (tints) =>
    set((state) => ({ keyframeTints: orNone(tints), tints: mergedOf({ ...state, keyframeTints: orNone(tints) }) })),
  setLiveTints: (tints) => set((state) => ({ liveTints: orNone(tints), tints: mergedOf({ ...state, liveTints: orNone(tints) }) })),
}));
