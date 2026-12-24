/**
 * `GET /capabilities` of the local backend: which engines this machine has, asked BEFORE a run so a missing tool is explained instead of failing
 * after the click. Same read policy as `GET /live/snapshot` (Bearer token, loopback).
 */

export type EngineToolId = 'fea-mesher' | 'fea-solver' | 'flow-solver' | 'topology-solver' | 'explicit-solver';

export interface EngineTool {
  readonly id: EngineToolId;
  readonly label: string;
  /** The executable was found and started. */
  readonly available: boolean;
  readonly version?: string;
  /** When unavailable: one sentence on what to install or set. */
  readonly hint?: string;
}

export interface KernelCapability {
  /** `occt`, `manifold`, or `none` before a kernel is installed. */
  readonly active: string;
  /** Exact B-rep (native OCCT) answers. */
  readonly exact: boolean;
  /** Why the exact kernel is not the active one. */
  readonly reason?: string;
}

export interface Capabilities {
  readonly kernel: KernelCapability;
  readonly tools: readonly EngineTool[];
}
