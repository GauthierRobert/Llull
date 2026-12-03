// A large document on its way into the window (UI-only, not persisted): set when a big snapshot arrives, before it is parsed; `hydrated`
// once the store holds it; cleared by the viewport after the frame that shows it (DocumentLoadSettled). The loading screen reads it.

import { create } from 'zustand';

/** A snapshot of at least this many characters shows the loading screen (smaller ones load within a frame or two). */
export const LARGE_SNAPSHOT_CHARS = 4_000_000;
/** Never stuck: the screen goes away after this long whatever happens. */
const GIVE_UP_MS = 180_000;

export interface DocumentLoad {
  /** Size of the snapshot text. */
  readonly bytes: number;
  /** The store holds the document; the scene is being built. */
  readonly hydrated: boolean;
}

interface DocumentLoadingState {
  load: DocumentLoad | null;
  begin(bytes: number): void;
  markHydrated(): void;
  finish(): void;
}

let giveUp: ReturnType<typeof setTimeout> | undefined;

export const useDocumentLoadingStore = create<DocumentLoadingState>()((set, get) => ({
  load: null,
  begin: (bytes) => {
    clearTimeout(giveUp);
    giveUp = setTimeout(() => get().finish(), GIVE_UP_MS);
    set({ load: { bytes, hydrated: false } });
  },
  markHydrated: () => {
    const { load } = get();
    if (load !== null && !load.hydrated) set({ load: { ...load, hydrated: true } });
  },
  finish: () => {
    clearTimeout(giveUp);
    if (get().load !== null) set({ load: null });
  },
}));
