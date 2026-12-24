// Review tab UI state (never serialized, not the document): the last check_prototype result, the document slice it was computed from
// (for the stale ◌ state), the open view, list filters/sort/grouping and the finding open in the Explain drawer.

import { create } from 'zustand';
import type { FindingGroup, FindingSort } from '@ui/viewModel/review/findings';
import type { CheckName, CheckStatus, DispositionStatus, PrototypeReview } from '@ui/viewModel/review/reviewTypes';

interface ReviewSource {
  readonly entities: unknown;
  readonly dynamics: unknown;
}

export type ReviewView = 'checks' | 'model';

interface ReviewState {
  /** The open view of the Review tab: the prototype checks or the model review (issues, viewpoints, display). */
  view: ReviewView;
  setView(view: ReviewView): void;
  result: PrototypeReview | null;
  /** Document slice the result was computed from; any later change to it makes the result stale. */
  source: ReviewSource | null;
  busy: boolean;
  /** Last refusal / progress line from running the checks. */
  status: string;
  checkFilter: CheckName | 'all';
  severityFilter: CheckStatus | 'all';
  reviewerFilter: DispositionStatus | 'all';
  sort: FindingSort;
  group: FindingGroup;
  /** findingKey of the item shown in the Explain drawer. */
  explainKey: string | null;
  /** Draw a severity badge at each finding on the model (FindingsOverlay). */
  markersShown: boolean;
  setMarkersShown(shown: boolean): void;
  setResult(result: PrototypeReview | null, source?: ReviewSource): void;
  setBusy(busy: boolean): void;
  setStatus(status: string): void;
  setCheckFilter(filter: CheckName | 'all'): void;
  /** Back to every finding (type, severity and reviewer filters to all). */
  clearFilters(): void;
  setSeverityFilter(filter: CheckStatus | 'all'): void;
  setReviewerFilter(filter: DispositionStatus | 'all'): void;
  setSort(sort: FindingSort): void;
  setGroup(group: FindingGroup): void;
  openExplain(findingKey: string | null): void;
}

export const useReviewStore = create<ReviewState>()((set) => ({
  view: 'checks',
  setView: (view) => set({ view }),
  result: null,
  source: null,
  busy: false,
  status: '',
  checkFilter: 'all',
  severityFilter: 'all',
  reviewerFilter: 'all',
  sort: 'severity',
  group: 'none',
  explainKey: null,
  markersShown: true,
  setMarkersShown: (markersShown) => set({ markersShown }),
  setResult: (result, source) => set({ result, source: result === null ? null : (source ?? null), explainKey: null }),
  setBusy: (busy) => set({ busy }),
  setStatus: (status) => set({ status }),
  setCheckFilter: (checkFilter) => set({ checkFilter }),
  clearFilters: () => set({ checkFilter: 'all', severityFilter: 'all', reviewerFilter: 'all' }),
  setSeverityFilter: (severityFilter) => set({ severityFilter }),
  setReviewerFilter: (reviewerFilter) => set({ reviewerFilter }),
  setSort: (sort) => set({ sort }),
  setGroup: (group) => set({ group }),
  openExplain: (explainKey) => set({ explainKey }),
}));

/** Stale = the entities or dynamics changed after the run (selection and camera changes do not count). */
export function isReviewStale(source: ReviewSource | null, current: ReviewSource): boolean {
  return source !== null && (source.entities !== current.entities || source.dynamics !== current.dynamics);
}
