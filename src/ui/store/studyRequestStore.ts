// A study asked for while it is still unclear which part to study (several solids, none selected): the Studies panel shows the choice.

import { create } from 'zustand';
import type { PartStudyType } from '@ui/viewModel/studies/partStudy';

interface StudyRequestState {
  /** The study waiting for its part; null = nothing asked. */
  type: PartStudyType | null;
  ask(type: PartStudyType | null): void;
}

export const useStudyRequestStore = create<StudyRequestState>()((set) => ({ type: null, ask: (type) => set({ type }) }));
