/** One structured report of a native job (a flow solve's drag sample): what the backend turns into a `/live` `progress` event (`@protocol/liveSync`). */

export interface JobEvent {
  /** The native job (`cfd_solve`). */
  readonly op: string;
  /** What the job works on (a case id). */
  readonly subject: string;
  readonly stage: string;
  readonly message: string;
  readonly step: number;
  readonly total: number;
  /** Finite named readouts of the sample (`cd`, `dragN`, `change`). */
  readonly values: Readonly<Record<string, number>>;
}
