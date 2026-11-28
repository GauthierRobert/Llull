/** Refusals of the document-link commands (AF-11): a stable LINK_* code, the offending ids and a one-line fix. */

import type { CadDocument } from '../../model/types';
import type { CommandResult } from '../types';
import { codedRejection } from '../noop';

export const LINK_REMEDIATION: Readonly<Record<string, string>> = {
  LINK_NOT_FOUND: 'read the ids with list_links',
  LINK_SOURCE_INVALID: 'give the text or fileKey of a valid .llull document (a save_document / serializeDocument file)',
  LINK_SOURCE_UNAVAILABLE:
    'import the file into the mesh asset store (CLI `link_document file=PATH`), or pass the document JSON as `text`; with --app the CLI and the backend must share the asset store',
  LINK_PARAM_INVALID: 'follow the parameter description in `llull describe link_document`',
  LINK_READ_ONLY:
    'a linked document is a read-only snapshot: use set_link_override for visibility and appearance, move / rotate the link instance for placement, refresh_link to re-read the file, embed_link to make it editable, unlink_document to remove it',
  LINK_LIMIT:
    'link a smaller document (fewer triangles, fewer nested instances); the limits are 1000000 triangles and 100000 expanded leaf entities',
  LINK_IN_USE: 'remove the instance arrays or components that still place the linked component, then unlink again',
};

/** A rejected result: summary `<command>: <code> — <message>; no-op.` with the error's ids / paths / fix. */
export function refuseLink(
  doc: CadDocument,
  command: string,
  code: string,
  message: string,
  options: { readonly ids?: readonly string[]; readonly path?: string } = {},
): CommandResult {
  return codedRejection(
    doc,
    command,
    code,
    message,
    LINK_REMEDIATION[code] ?? 'see the command description',
    options.ids ?? [],
    options.path !== undefined ? [options.path] : [],
  );
}
