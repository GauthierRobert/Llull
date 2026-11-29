/**
 * Selection-only export, one rule for every exporter: `useSelection: true` exports exactly the document's current selection (`doc.selection`).
 * @invariant useSelection absent / false -> the ids the caller passed, untouched (omitted = everything, the existing meaning)
 * @invariant useSelection true -> the selected ids of the right dimension (3D exporters keep 3D ids, 2D exporters 2D ids), in selection order
 * @failure useSelection with explicit ids -> EXPORT_SELECTION_CONFLICT; nothing selected (or nothing of the right dimension) -> EXPORT_SELECTION_EMPTY, never "everything"
 */

import type { CommandResult } from '../types';
import { codedRejection } from '../noop';
import { z } from '../schema';
import { is2D, type CadDocument } from '../../model/types';

export const useSelectionField = z
  .boolean()
  .optional()
  .describe(
    "true: export only the entities in the selection held by the document this command runs on (a file's saved selection; under llull --app the live server document's selection, set with set_selection; NOT the viewport highlight, which the UI does not send) instead of everything. " +
      'Cannot be combined with an explicit id list (refused EXPORT_SELECTION_CONFLICT); an empty selection, or one with no entity this format can write, ' +
      'is refused (EXPORT_SELECTION_EMPTY) and never falls back to exporting everything. Default false.',
  );

export interface ExportSelection {
  /** The ids to export; undefined = no restriction (the exporter's default scope). */
  readonly ids: readonly string[] | undefined;
}

/** True when `resolved` is the refusal (nothing to export). */
export const selectionRefused = (resolved: ExportSelection | CommandResult): resolved is CommandResult => 'document' in resolved;

/** The ids `command` exports: `ids` as passed, or the document selection when `useSelection` is true. `field` names the id parameter in refusals. */
export function exportSelection(
  doc: CadDocument,
  command: string,
  ids: readonly string[] | undefined,
  useSelection: boolean | undefined,
  scope: '2d' | '3d',
  field: 'ids' | 'entityIds',
): ExportSelection | CommandResult {
  if (useSelection !== true) return { ids };
  if (ids !== undefined) {
    return codedRejection(
      doc,
      command,
      'EXPORT_SELECTION_CONFLICT',
      `useSelection and ${field} were both given`,
      `Pass either useSelection:true or an explicit ${field} list, not both.`,
      [],
      [field],
    );
  }
  const wanted = [...new Set(doc.selection)].filter((id) => {
    const entity = Object.hasOwn(doc.entities, id) ? doc.entities[id] : undefined;
    return entity !== undefined && is2D(entity) === (scope === '2d');
  });
  if (wanted.length > 0) return { ids: wanted };
  const why =
    doc.selection.length === 0
      ? 'nothing is selected'
      : `the ${doc.selection.length} selected entit(y|ies) include no ${scope === '2d' ? '2D' : '3D'} entity`;
  return codedRejection(
    doc,
    command,
    'EXPORT_SELECTION_EMPTY',
    why,
    'Select the entities to export with set_selection, or omit useSelection to export everything.',
    [...doc.selection],
    ['useSelection'],
  );
}
