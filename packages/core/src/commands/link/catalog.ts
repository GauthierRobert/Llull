/** External document references: link, refresh, override, unlink, embed, list (RV1 RV-M5). */

import { commandCatalog } from '../schema';
import { linkDocument } from './linkDocument';
import { refreshLink } from './refreshLink';
import { setLinkOverride } from './setLinkOverride';
import { embedLink, unlinkDocument } from './unlinkEmbed';
import { listLinks } from './listLinks';

export const linkCommands = commandCatalog(linkDocument, refreshLink, setLinkOverride, unlinkDocument, embedLink, listLinks);
