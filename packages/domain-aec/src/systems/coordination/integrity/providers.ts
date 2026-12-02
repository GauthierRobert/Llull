/** Integrity providers: a plugin (drawings, work packages ...) contributes the dangling references of its own slice to `check_integrity`; reported only, never repaired by `repair_integrity`. */

import type { CadDocument } from '@core/model/types';

export interface ProviderIntegrityFinding {
  readonly code: 'INT_DANGLING_HOST';
  readonly objectIds: readonly string[];
  readonly message: string;
}

export type IntegrityProvider = (doc: CadDocument) => readonly ProviderIntegrityFinding[];

const providers = new Map<string, IntegrityProvider>();

/** Registers `provider` under `name` (registering a name again replaces it). */
export function registerIntegrityProvider(name: string, provider: IntegrityProvider): void {
  providers.set(name, provider);
}

/** Findings of every registered provider, in registration order. */
export const providerFindings = (doc: CadDocument): ProviderIntegrityFinding[] =>
  [...providers.values()].flatMap((provider) => [...provider(doc)]);
