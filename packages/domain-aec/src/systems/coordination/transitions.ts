/**
 * Status transition table (FR-S3P-30). Reviewer-only: setting `approved` and leaving it. Every other transition is open to both roles.
 *
 *   from \ to   working  in_review  rejected  approved
 *   working        -        yes        -        yes (reviewer)
 *   in_review     yes        -        yes       yes (reviewer)
 *   rejected      yes       yes         -        -
 *   approved     yes (reviewer) -       -        -
 */

import type { ObjectState, StatusRole } from './model';

const NEXT: Readonly<Record<ObjectState, readonly ObjectState[]>> = {
  working: ['in_review', 'approved'],
  in_review: ['working', 'rejected', 'approved'],
  rejected: ['working', 'in_review'],
  approved: ['working'],
};

export const isLegalTransition = (from: ObjectState, to: ObjectState): boolean => NEXT[from].includes(to);

/** Whether the change needs the reviewer role: setting or leaving `approved`. */
export const needsReviewer = (from: ObjectState, to: ObjectState): boolean => to === 'approved' || from === 'approved';

export type TransitionVerdict = 'ok' | 'role' | 'illegal';

export function judgeTransition(from: ObjectState, to: ObjectState, role: StatusRole): TransitionVerdict {
  if (needsReviewer(from, to) && role !== 'reviewer') return 'role';
  return isLegalTransition(from, to) ? 'ok' : 'illegal';
}
