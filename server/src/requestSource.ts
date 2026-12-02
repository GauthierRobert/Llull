/** The live-command `source` a REST request body asks for: the `llull` CLI marks its calls `client: 'cli'`, everything else is `rest`. */

import { isRecord } from '@lib/isRecord';
import type { LiveCommandSource } from '@protocol/liveSync';

export const requestSource = (body: unknown): LiveCommandSource => (isRecord(body) && body['client'] === 'cli' ? 'cli' : 'rest');
