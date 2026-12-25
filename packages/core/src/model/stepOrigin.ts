/** `FeatureStep.origin`: who made a step, when, and as part of which plan. Declared beside types.ts by interface merging (mergedStepKeys.ts). */

export interface StepOrigin {
  /** `app`: a person in the desktop app; `cli`: the `llull` CLI, which agents and scripts drive. */
  readonly source: 'app' | 'cli';
  /** ISO time, given by the host (commands never read a clock). */
  readonly at: string;
  /** Id of the first step of the plan the step came with: steps of one plan are read as one action. Absent = a step of its own. */
  readonly plan?: string;
  /** What the plan does and why, in the words of who wrote it. */
  readonly title?: string;
  readonly reason?: string;
}

declare module './types' {
  interface FeatureStep {
    /** Absent when the host gave none (tests, documents of earlier versions). */
    origin?: StepOrigin;
    /** Who last changed the params of the step after it was made. */
    edited?: StepOrigin;
  }
}
