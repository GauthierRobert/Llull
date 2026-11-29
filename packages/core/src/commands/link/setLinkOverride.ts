/** set_link_override — visibility, appearance and hidden members of a linked document (RV1 RV-M5). */

import type { DocumentLink } from '../../model/documentLink';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { changed } from '../noop';
import { refuseLink } from './refusal';
import { appearanceOverride, isAppearance, withLink } from './overrides';

const COMMAND = 'set_link_override';

/**
 * @affects [instanceId] — the link instance; only links[linkId].overrides changes
 * @invariant overrides are viewing data: the snapshot, mass and exchange geometry are untouched; hiddenEntityIds replaces the previous list ([] clears it)
 * @failure unknown linkId -> LINK_NOT_FOUND; nothing to set, color without appearance, unknown library id, bad colour or a hiddenEntityIds member that is not an entity of the main component -> LINK_PARAM_INVALID
 */
export const setLinkOverride = defineCommand({
  name: COMMAND,
  annotations: { idempotent: true },
  description:
    'Change how a linked document is shown without touching its read-only snapshot: visible (hide / show the whole link), appearance (a library appearance id drawn over every member, null clears it; color tints it) ' +
    "and hiddenEntityIds (members of the link's main component to hide; [] shows them all again). Give at least one. Move or rotate the link instance to place it. " +
    'Refusals: LINK_NOT_FOUND, LINK_PARAM_INVALID.',
  params: z.object({
    linkId: z.string().describe('Id of the link (list_links).'),
    visible: z.boolean().optional().describe('false hides the whole linked document, true shows it.'),
    appearance: z
      .string()
      .nullable()
      .optional()
      .describe('Library appearance id (list_appearances) drawn over every member of the link; null removes the override.'),
    color: z.string().optional().describe('Hex "#rrggbb" tint for `appearance`. Needs a non-null appearance.'),
    hiddenEntityIds: z
      .array(z.string())
      .optional()
      .describe(
        "Entity ids of the link's main component (list_links shows the component) to hide; replaces the previous list, [] clears it.",
      ),
  }),
  run: (doc, params): CommandResult => {
    const link: DocumentLink | undefined = Object.hasOwn(doc.links ?? {}, params.linkId) ? doc.links?.[params.linkId] : undefined;
    if (link === undefined)
      return refuseLink(doc, COMMAND, 'LINK_NOT_FOUND', `no link '${params.linkId}'`, { ids: [params.linkId], path: 'linkId' });
    if (params.visible === undefined && params.appearance === undefined && params.hiddenEntityIds === undefined)
      return refuseLink(doc, COMMAND, 'LINK_PARAM_INVALID', 'give at least one of visible, appearance, hiddenEntityIds', {
        path: 'visible',
      });
    if (params.color !== undefined && (params.appearance === undefined || params.appearance === null))
      return refuseLink(doc, COMMAND, 'LINK_PARAM_INVALID', 'color needs a non-null appearance', { path: 'color' });
    const member = doc.components[link.componentId]?.entities ?? {};
    const unknown = (params.hiddenEntityIds ?? []).filter((id) => !Object.hasOwn(member, id));
    if (unknown.length > 0)
      return refuseLink(doc, COMMAND, 'LINK_PARAM_INVALID', `not entities of component ${link.componentId}: ${unknown.join(', ')}`, {
        ids: unknown,
        path: 'hiddenEntityIds',
      });
    let appearance = link.overrides.appearance;
    if (params.appearance === null) appearance = undefined;
    else if (params.appearance !== undefined) {
      const built = appearanceOverride(doc, COMMAND, params.appearance, params.color);
      if (!isAppearance(built)) return built;
      appearance = built;
    }
    const hidden = params.hiddenEntityIds === undefined ? link.overrides.hiddenEntityIds : params.hiddenEntityIds;
    const overrides: DocumentLink['overrides'] = {
      visible: params.visible ?? link.overrides.visible,
      ...(appearance === undefined ? {} : { appearance }),
      ...(hidden === undefined || hidden.length === 0 ? {} : { hiddenEntityIds: [...new Set(hidden)] }),
    };
    return changed(
      withLink(doc, { ...link, overrides }),
      `set_link_override: '${link.name}' (${link.id}): ${overrides.visible ? 'visible' : 'hidden'}, appearance ${overrides.appearance?.libraryId ?? (overrides.appearance === undefined ? 'none' : 'custom')}, ${overrides.hiddenEntityIds?.length ?? 0} hidden member(s).`,
      [link.instanceId],
    );
  },
});
