// Face picking for a study (UI-only): which study asks, for what (support, load, thermal condition), the faces clicked so far and the
// draft of the condition. Nothing reaches the document until the pick bar adds it through `dispatch`.

import { onDocumentReplaced } from './documentReplaced';
import { create } from 'zustand';
import type { ConditionDraft, PickPurpose, PickedFace } from '@ui/studies/pickedConditions';

interface FaceHover {
  readonly entityId: string;
  readonly region: readonly number[];
}

interface StudyPickState {
  /** Study being set up; null = not picking. */
  analysisId: string | null;
  purpose: PickPurpose;
  /** Parts of the study: only their faces can be picked. */
  partIds: readonly string[];
  faces: readonly PickedFace[];
  hover: FaceHover | null;
  /** The condition being changed; null = a new one. */
  editingId: string | null;
  draft: ConditionDraft;
  start(request: {
    analysisId: string;
    purpose: PickPurpose;
    partIds: readonly string[];
    editing?: { readonly id: string; readonly draft: Partial<ConditionDraft> };
  }): void;
  stop(): void;
  /** Adds the face, or removes it when it is already picked. */
  toggleFace(face: PickedFace): void;
  /** Forgets the picked faces `isKept` refuses. */
  keepFaces(isKept: (face: PickedFace) => boolean): void;
  setHover(hover: FaceHover | null): void;
  setDraft(patch: Partial<ConditionDraft>): void;
}

const NEW_DRAFT: ConditionDraft = { support: 'fixed', load: 'force', direction: 'into', thermal: 'temperature', amount: 100, ambient: 20 };

const sameFace = (a: PickedFace, b: PickedFace): boolean => a.entityId === b.entityId && b.region.some((index) => a.region.includes(index));

export const useStudyPickStore = create<StudyPickState>()((set) => ({
  analysisId: null,
  purpose: 'support',
  partIds: [],
  faces: [],
  hover: null,
  editingId: null,
  draft: NEW_DRAFT,
  start: ({ editing, ...request }) =>
    set({
      ...request,
      faces: [],
      hover: null,
      editingId: editing?.id ?? null,
      draft: { ...NEW_DRAFT, ...(request.purpose === 'thermal' ? { amount: 80 } : {}), ...editing?.draft },
    }),
  stop: () => set({ analysisId: null, partIds: [], faces: [], hover: null, editingId: null }),
  toggleFace: (face) =>
    set(({ faces }) => ({
      faces: faces.some((held) => sameFace(held, face)) ? faces.filter((held) => !sameFace(held, face)) : [...faces, face],
    })),
  keepFaces: (isKept) => set(({ faces }) => ({ faces: faces.filter(isKept), hover: null })),
  setHover: (hover) => set({ hover }),
  setDraft: (patch) => set(({ draft }) => ({ draft: { ...draft, ...patch } })),
}));

onDocumentReplaced(() => useStudyPickStore.getState().stop());
