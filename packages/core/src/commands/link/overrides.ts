/** Shared pieces of the link commands: the appearance override, the link record writer and the removal of a link's components. */

import type { Appearance } from '../../model/appearance';
import { APPEARANCE_LIBRARY, libraryAppearance } from '../../model/appearanceLibrary';
import type { DocumentLink } from '../../model/documentLink';
import type { CadDocument, Component } from '../../model/types';
import { isHexColor } from '../../lib/isHexColor';
import type { CommandResult } from '../types';
import { refuseLink } from './refusal';

/** The library appearance `id` (optionally tinted with `color`) as a link override, or the refusal of `command`. */
export function appearanceOverride(doc: CadDocument, command: string, id: string, color: string | undefined): Appearance | CommandResult {
  const entry = libraryAppearance(id);
  if (entry === undefined)
    return refuseLink(
      doc,
      command,
      'LINK_PARAM_INVALID',
      `no library appearance '${id}' (known: ${APPEARANCE_LIBRARY.map((e) => e.id).join(', ')})`,
      { path: 'appearance' },
    );
  if (color !== undefined && !isHexColor(color))
    return refuseLink(doc, command, 'LINK_PARAM_INVALID', `color must be a "#rrggbb" hex colour, got '${color}'`, { path: 'color' });
  return {
    ...entry.appearance,
    ...(color !== undefined ? { baseColor: { ...entry.appearance.baseColor, value: color } } : {}),
    libraryId: entry.id,
  };
}

export const isAppearance = (value: Appearance | CommandResult): value is Appearance => !('summary' in value);

/** `doc` with `link` stored (appended to `linkOrder` when new). */
export function withLink(doc: CadDocument, link: DocumentLink): CadDocument {
  const known = Object.hasOwn(doc.links ?? {}, link.id);
  return {
    ...doc,
    links: { ...doc.links, [link.id]: link },
    linkOrder: known ? (doc.linkOrder ?? []) : [...(doc.linkOrder ?? []), link.id],
  };
}

/** `doc` without the link record; `links` / `linkOrder` are dropped with the last one so an unlinked document equals one never linked. */
export function withoutLinkRecord(doc: CadDocument, linkId: string): CadDocument {
  const links = Object.fromEntries(Object.entries(doc.links ?? {}).filter(([id]) => id !== linkId));
  const { links: _previous, linkOrder: _order, ...rest } = doc;
  if (Object.keys(links).length === 0) return rest;
  return { ...rest, links, linkOrder: (doc.linkOrder ?? []).filter((id) => id !== linkId) };
}

/** Components of link `linkId` (main one first). */
export const componentsOfLink = (doc: CadDocument, link: DocumentLink): Component[] =>
  Object.values(doc.components)
    .filter((component) => component.linkId === link.id)
    .sort((a, b) => Number(b.id === link.componentId) - Number(a.id === link.componentId));
