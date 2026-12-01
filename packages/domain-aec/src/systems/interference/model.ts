/**
 * Interference slice (`doc.systems.interference`, gap 12 S3P-M2, TR-S3P-14): aspect settings, clearance distances per class pair, the opt-in local
 * check and the stored interference records.
 * @invariant a record id is its key `<lowId>|<highId>|<aspectA>/<aspectB>` (object ids sorted, aspects in `ASPECTS` order): predictable from the pair
 */

export const ASPECTS = ['physical', 'insulation', 'maintenance', 'operational'] as const;
export type Aspect = (typeof ASPECTS)[number];

export const ASPECT_SETTINGS = ['required', 'optional', 'off'] as const;
export type AspectSetting = (typeof ASPECT_SETTINGS)[number];

/** Ordered from the most to the least serious. */
export const SEVERITIES = ['severe', 'clearance', 'optional'] as const;
export type InterferenceSeverity = (typeof SEVERITIES)[number];

export const RECORD_STATES = ['new', 'kept', 'resolved'] as const;
export type RecordState = (typeof RECORD_STATES)[number];

export const RECORD_ACTIONS = ['undefined', 'edit', 'none'] as const;
export type RecordAction = (typeof RECORD_ACTIONS)[number];

export interface InterferenceRecord {
  readonly id: string;
  /** Owning object ids, sorted. */
  readonly pair: readonly [string, string];
  readonly aspects: readonly [Aspect, Aspect];
  readonly severity: InterferenceSeverity;
  readonly state: RecordState;
  /** Required action: `none` = accepted (needs a reason). */
  readonly action: RecordAction;
  readonly reason?: string;
  /** Run ordinal (`lastRunStep` of the slice) that first found it. */
  readonly firstStep: number;
  /** Run ordinal that last found it (a resolved record keeps the last run that still saw it). */
  readonly lastStep: number;
}

export interface InterferenceSlice {
  readonly version: 1;
  readonly aspects: Readonly<Record<Aspect, AspectSetting>>;
  /** Minimum gap in mm between two physical bodies of a class pair; keys are `<classA>/<classB>` with the classes sorted. */
  readonly clearanceMm: Readonly<Record<string, number>>;
  /** Local detect after every mutating command (plugin reconcile). */
  readonly localCheck: boolean;
  readonly records: Readonly<Record<string, InterferenceRecord>>;
  /** Ordinal of the last `run_interference_check` (null before the first). */
  readonly lastRunStep: number | null;
}

export const DEFAULT_ASPECTS: Readonly<Record<Aspect, AspectSetting>> = {
  physical: 'required',
  insulation: 'required',
  maintenance: 'optional',
  operational: 'off',
};

export const EMPTY_INTERFERENCE: InterferenceSlice = {
  version: 1,
  aspects: DEFAULT_ASPECTS,
  clearanceMm: {},
  localCheck: false,
  records: {},
  lastRunStep: null,
};

/** Class-pair key: the two classes sorted. */
export const classPairKey = (a: string, b: string): string => (a <= b ? `${a}/${b}` : `${b}/${a}`);
