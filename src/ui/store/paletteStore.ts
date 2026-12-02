// Command palette UI state: open, persisted recents (the empty-query list), last result toast (palette runs + any refusal).

import { create } from 'zustand';
import { readStored, writeStored } from './persistence';
import type { ResultOutcome } from './resultOutcome';

const STORAGE_KEY = 'llull-palette-recent';
const RECENT_LIMIT = 5;

function readRecent(): string[] {
  const stored = readStored(STORAGE_KEY);
  return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string').slice(0, RECENT_LIMIT) : [];
}

export interface PaletteResult {
  /** Per result, so a repeated summary is still a new toast. */
  id: number;
  commandName: string;
  summary: string;
  /** Refused / failed results stay until dismissed or superseded; done ones time out. */
  outcome: ResultOutcome;
}

/** A gated command the user filled in the palette form: signed in the app (SignActDialog) before it is dispatched. */
export interface SigningRequest {
  readonly command: string;
  readonly params: Record<string, unknown>;
}

interface PaletteStoreState {
  open: boolean;
  /** Command whose param form opens first; cleared on close. */
  pendingCommand: string | null;
  /** Values the pending command's form starts with, on top of the selection pre-fill (e.g. the boolean operation). */
  pendingParams: Readonly<Record<string, unknown>> | null;
  /** Most recent first, ≤ RECENT_LIMIT. */
  recentIds: readonly string[];
  result: PaletteResult | null;
  /** The human act awaiting its signature; shown by `SignedActHost`. */
  signing: SigningRequest | null;
  setOpen(open: boolean): void;
  /** Opens the palette straight on `name`'s param form. */
  openCommand(name: string, presetParams?: Readonly<Record<string, unknown>>): void;
  requestSigning(request: SigningRequest | null): void;
  showResult(result: Omit<PaletteResult, 'id'>): void;
  dismissResult(): void;
  recordRecent(id: string): void;
}

export const usePaletteStore = create<PaletteStoreState>()((set, get) => ({
  open: false,
  pendingCommand: null,
  pendingParams: null,
  recentIds: readRecent(),
  result: null,
  signing: null,

  setOpen(open: boolean): void {
    set(open ? { open } : { open, pendingCommand: null, pendingParams: null });
  },

  openCommand(name: string, presetParams?: Readonly<Record<string, unknown>>): void {
    set({ open: true, pendingCommand: name, pendingParams: presetParams ?? null });
  },

  requestSigning(request: SigningRequest | null): void {
    set({ signing: request });
  },

  showResult(result: Omit<PaletteResult, 'id'>): void {
    set({ result: { ...result, id: (get().result?.id ?? 0) + 1 } });
  },

  dismissResult(): void {
    set({ result: null });
  },

  recordRecent(id: string): void {
    const recentIds = [id, ...get().recentIds.filter((existing) => existing !== id)].slice(0, RECENT_LIMIT);
    writeStored(STORAGE_KEY, recentIds);
    set({ recentIds });
  },
}));
