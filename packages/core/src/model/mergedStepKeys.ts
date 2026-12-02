/** `FeatureStep.mergedStepKeys` (SIG-REPLAY) and `literalPaths` (TR-SCN-03), declared beside types.ts (at its line budget) by interface merging. */

import { stepKeyOf } from '../lib/id';
import type { FeatureStep } from './types';

/** Every step key `step` stands for: its own and those `squash_steps` merged into it (a signed record stamped by any of them stays live). */
export function stepKeysOf(step: FeatureStep): string[] {
  return [stepKeyOf(step.id), ...(step.mergedStepKeys ?? [])];
}

declare module './types' {
  interface FeatureStep {
    /** Keys of the steps `squash_steps` merged into this one besides its own: a signed record stamped by any of them stays live (SIG-REPLAY). */
    mergedStepKeys?: readonly string[];
    /** Key paths (`size[0]`, `a.b`) of the `params` subtrees that are data, not instructions (a `$fromStep` bound value, or `{ $literal }` a plan wrote): replay never reads `=expr` or ids in them. */
    literalPaths?: readonly string[];
  }
}
