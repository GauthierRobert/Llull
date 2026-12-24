// Tells UI state kept outside the document that another document took its place (New, Open, restore). Ids are minted per step, so two
// documents often hold a case with the same id: what was remembered under it belongs to the document that left.

import { WHOLE_DOCUMENT_REPLACEMENTS } from '@core/commands/derivation';

const listeners = new Set<() => void>();

/** Calls `listener` at every replacement; returns the unsubscribe function. */
export function onDocumentReplaced(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function announceDocumentReplaced(): void {
  for (const listener of [...listeners]) listener();
}

/** To call when the command `name` is about to change the document. */
export function announceIfReplacing(name: string): void {
  if (WHOLE_DOCUMENT_REPLACEMENTS.has(name)) announceDocumentReplaced();
}
