/** Access to the interference slice of the document (the only file that reads `CadDocument.systems`). */

import type { CadDocument } from '@core/model/types';
import type { SystemsModel } from '../types';
import { EMPTY_INTERFERENCE, type InterferenceSlice } from './model';

/** The slice of `doc`, or the defaults when no interference command ran yet. */
export function getInterference(doc: CadDocument): InterferenceSlice {
  const systems: SystemsModel | undefined = doc.systems;
  return systems?.interference ?? EMPTY_INTERFERENCE;
}

/** `doc` with the interference slice replaced (other `systems` areas untouched). */
export function withInterference(doc: CadDocument, slice: InterferenceSlice): CadDocument {
  return { ...doc, systems: { ...doc.systems, interference: slice } };
}
