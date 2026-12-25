// A study asked for while it is still unclear which part to study (several solids, none selected): the Studies panel shows the choice.

import { create } from 'zustand';
import type { PartStudyType } from '@ui/studies/partStudy';

interface StudyRequestState {
  /** The study waiting for its part; null = nothing asked. */
  type: PartStudyType | null;
  ask(type: PartStudyType | null): void;
  /** The special studies are listed. */
  specific: boolean;
  showSpecific(specific: boolean): void;
}

export const useStudyRequestStore = create<StudyRequestState>()((set) => ({
  type: null,
  ask: (type) => set({ type }),
  specific: false,
  showSpecific: (specific) => set({ specific }),
}));
