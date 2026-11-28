/** Reading and parsing the document a link points at (RV1 RV-M5): the mesh asset store file or inline text, parsed by the loader `load_document` uses. */

import type { CadDocument } from '../../model/types';
import type { CommandResult, ExecutionContext } from '../types';
import { currentContext } from '../context';
import { deserializeDocument } from '../persistence/serialization';
import { sha256Hex } from '../../lib/sha256';
import { errorMessage } from '../../lib/errorMessage';
import { refuseLink } from './refusal';

const SHA256 = /^[0-9a-f]{64}$/;

export interface LinkSource {
  readonly document: CadDocument;
  /** sha256 of the file bytes (= the asset store key; of the UTF-8 text when given inline). */
  readonly key: string;
}

/** The source named by exactly one of `fileKey` / `text`, or the refusal of `command`. */
export function openLinkSource(
  doc: CadDocument,
  command: string,
  params: { readonly fileKey?: string | undefined; readonly text?: string | undefined },
  ctx: ExecutionContext | undefined,
): LinkSource | CommandResult {
  const { fileKey, text } = params;
  if ((fileKey === undefined) === (text === undefined))
    return refuseLink(doc, command, 'LINK_PARAM_INVALID', 'give exactly one of fileKey or text', { path: 'fileKey' });
  const context = ctx ?? currentContext();
  let json: string;
  let key: string;
  if (fileKey !== undefined) {
    if (!SHA256.test(fileKey))
      return refuseLink(doc, command, 'LINK_PARAM_INVALID', 'fileKey must be 64 lowercase hex characters (the sha256 of the file)', {
        path: 'fileKey',
      });
    const assets = context.meshAssets ?? null;
    if (assets === null)
      return refuseLink(doc, command, 'LINK_SOURCE_UNAVAILABLE', 'this host has no mesh asset store, so the file cannot be read', {
        path: 'fileKey',
      });
    const bytes = assets.readFile(fileKey);
    if (bytes === null)
      return refuseLink(doc, command, 'LINK_SOURCE_UNAVAILABLE', `the asset store holds no file ${fileKey}`, { path: 'fileKey' });
    json = new TextDecoder().decode(bytes);
    key = fileKey;
  } else {
    json = text as string;
    key = sha256Hex(json);
  }
  try {
    return { document: deserializeDocument(json, { kernel: context.kernel }), key };
  } catch (error) {
    return refuseLink(doc, command, 'LINK_SOURCE_INVALID', errorMessage(error), { path: fileKey !== undefined ? 'fileKey' : 'text' });
  }
}

export const isLinkSource = (value: LinkSource | CommandResult): value is LinkSource => 'document' in value && 'key' in value;
