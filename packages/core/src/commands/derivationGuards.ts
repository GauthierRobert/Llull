/** Every derivation guard `execute` consults: the core ones (document links) first, then the installed plugins'. */

import type { DerivationGuard } from './derivation';
import { linkGuard } from './link/linkGuard';
import { pluginGuards } from '../plugins/host';

const CORE_GUARDS: readonly DerivationGuard[] = [linkGuard];

export function activeGuards(): DerivationGuard[] {
  return [...CORE_GUARDS, ...pluginGuards()];
}
